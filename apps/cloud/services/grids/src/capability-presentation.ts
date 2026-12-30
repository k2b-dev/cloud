import type { CapabilityPresentationCatalog } from "@k2b/cloud/contracts";

export const gridsCapabilityPresentation: CapabilityPresentationCatalog = {
  baseLocale: "en",
  translations: {
    de: {
      events: {
        "record.saved": { title: "Datensatz gespeichert", description: "Ein Datensatz wurde in einer Base angelegt oder geändert." },
      },
      types: {
        "base-table": { title: "Grids-Tabelle", description: "Eine Tabelle in einer Grids-Base." },
        "base-record": { title: "Grids-Datensatz", description: "Ein Datensatz in einer Grids-Tabelle." },
        base: {
          title: "Grids-Base",
          codeAccount: { name: "Code einer Grids-Base", description: "Dienstkonto einer Grids-Base" },
          description: "Eine Grids-Base mit ihren Tabellen.",
        },
      },
      queries: {
        "base-table.read": {
          title: "Grids-Tabelle bestimmen",
          description: "Base und Tabellenname einer grids.base-table-Referenz ermitteln.",
          input: { id: "Ressourcen-ID aus der aktuellen Ansicht." },
        },
        "base-record.read": {
          title: "Grids-Datensatz bestimmen",
          description: "Base, Tabellenname und Datensatznummer einer grids.base-record-Referenz für record.read ermitteln.",
          input: { id: "Ressourcen-ID aus der aktuellen Ansicht." },
        },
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
        "base.context": {
          title: "Aktuelle Grids-Base",
          description: "Tabellennamen und Zeilenanzahl in dieser Base. Einzelne Zeilen mit records.list lesen.",
        },
        "base.readable": {
          title: "Leser für Grids-Base prüfen",
          description: "Prüfen, welche aktuellen Konten diese Ressource lesen dürfen; ohne Inhaltszugriff.",
          input: {
            id: "Öffentliche ID der Ressource.",
            container: "Erwarteter aktueller Ort; nur bei Typen mit Ort.",
            "container.type": "Typ des erwarteten Orts.",
            "container.id": "Öffentliche ID des erwarteten Orts.",
            principals: "Konkrete Konten, deren Leserecht geprüft wird; höchstens 500.",
          },
        },
        "base.read": {
          title: "Grids-Base lesen",
          description: "Einen grids.base ref lesen: Name und eigene Berechtigung.",
          input: { id: "ID der Base." },
        },
        "records.list": {
          title: "Grids-Datensätze auflisten",
          description:
            "Eine Seite der Datensätze einer Grids-Tabelle mit allen Feldern lesen, die neuesten zuerst, sofern nicht sortiert; höchstens 200 je Aufruf. matching zählt alle Datensätze, die die Suche findet. Für eine ganze Tabelle page.nextCursor als cursor übergeben, bis page.hasMore false ist: Zwischenzeitliche Änderungen an Datensätzen lassen keinen anderen doppelt erscheinen oder fehlen. Eine Seite mit mehr als 50 Datensätzen oder mit cursor endet früher, wenn sie zu groß würde.",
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
            limit: "Datensätze auf dieser Seite, 1 bis 200.",
            offset: "Zu überspringende Datensätze: offset der vorigen Seite plus ihre Zeilen. Nur mit einem limit bis 50.",
            cursor:
              "page.nextCursor der vorigen Seite, mit derselben Tabelle, denselben Filtern, derselben Suche und Reihenfolge. Nicht mit offset.",
          },
        },
        "record.read": {
          title: "Grids-Datensatz lesen",
          description:
            "Einen Datensatz einer Grids-Tabelle mit allen Feldern lesen, mit seiner Revision für eine Änderung und den Namen der Personen, die er nennt.",
          input: { table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.", record: "ID des Datensatzes." },
        },
        "record.next-number": {
          title: "Nächste Grids-Nummer ansehen",
          description:
            "Die Nummer lesen, die das nächste Finalisieren der Tabelle vergibt, ohne sie zu reservieren; als expectNumber an record.finalize übergeben. Braucht Schreibrecht.",
          input: { table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat." },
        },
        "base.managers": {
          title: "Verwaltende ermitteln",
          description: "Eine begrenzte Seite von Personen mit aktuellen Verwaltungsrechten ermitteln.",
          input: {
            id: "ID der Base.",
            afterId: "Letzte Personen-UUID der vorherigen Seite; sortiert nach UUID.",
            userId: "Nur diese Person unmittelbar vor der Zustellung erneut prüfen.",
            limit: "Höchstzahl verwaltender Personen auf dieser Seite.",
          },
        },
        "base.search": {
          title: "Grids-Bases suchen",
          description:
            "Eine lesbare Grids-Base anhand eines Teils ihres Namens finden, wenn ihre ID unbekannt ist. Die zurückgegebenen grids.base-Refs mit base.read lesen.",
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
      },
      actions: {
        "record.create": {
          title: "Grids-Datensatz anlegen",
          description:
            "Einen Datensatz in einer Grids-Tabelle mit Werten nach Feldnamen anlegen; die Regeln der Tabelle prüfen sie. Gibt ID und Revision zurück. Den Idempotenzschlüssel nur wiederverwenden, um dieselbe Anlage zu wiederholen.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            values: "Feldwerte nach Feldnamen; nur die genannten Felder ändern sich. Die Regeln der Tabelle prüfen sie.",
          },
        },
        "record.update": {
          title: "Grids-Datensatz ändern",
          description:
            "Die genannten Felder eines Datensatzes bei der Revision aus record.read ändern; ein seitdem geänderter Datensatz wird abgelehnt (RECORD_CHANGED): neu lesen. Ein finalisierter Datensatz ändert sich nicht mehr.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            record: "ID des Datensatzes.",
            revision:
              "Revision des Datensatzes, von der die Änderung ausgeht, aus record.read; ein seitdem geänderter Datensatz wird abgelehnt.",
            values: "Feldwerte nach Feldnamen; nur die genannten Felder ändern sich. Die Regeln der Tabelle prüfen sie.",
          },
        },
        "file.upload": {
          title: "Datei in eine Grids-Base hochladen",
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
        "record.finalize": {
          title: "Grids-Datensatz finalisieren",
          description:
            "Einen Entwurf bei seiner Revision finalisieren: Er erhält die nächste Nummer der Tabelle und wird endgültig gesperrt; eine Korrektur ist danach ein Storno. expectNumber aus record.next-number übergeben. Fragt im Chat immer nach.",
          input: {
            table: "Name der Tabelle in der Base, wie ihre Adresse ihn hat.",
            record: "ID des Datensatzes.",
            revision:
              "Revision des Datensatzes, von der die Änderung ausgeht, aus record.read; ein seitdem geänderter Datensatz wird abgelehnt.",
            values: "Feldwerte, die sich im selben Schritt ändern; das Finalisieren prüft sie mit dem Rest.",
            expectNumber: "Die Nummer aus record.next-number; abgelehnt, wenn der Datensatz eine andere erhielte.",
          },
        },
      },
    },
  },
};
