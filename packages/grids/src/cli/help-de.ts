/** German help text for `cld grids`, keyed by the English text. `cli.test.ts` requires an entry for every help string. */
export const GRIDS_CLI_HELP_DE: Readonly<Record<string, string>> = {
  "Work with the records of Grids bases through the Grids HTTP API.":
    "Mit den Datensätzen von Grids-Basen über die Grids-HTTP-API arbeiten.",
  "Work with Grids v2 bases (preview)": "Mit Grids-v2-Bases arbeiten (Vorschau)",
  "Read, create, change, and finalise records of Grids v2 tables":
    "Datensätze von Grids-v2-Tabellen lesen, anlegen, ändern und finalisieren",
  "List records of a Grids v2 table": "Datensätze einer Grids-v2-Tabelle auflisten",
  "One page of records, newest first unless --sort says otherwise. --json returns every field, the people named and the counts.":
    "Eine Seite Datensätze, die neuesten zuerst, sofern --sort nichts anderes sagt. --json liefert alle Felder, die genannten Personen und die Anzahlen.",
  "Base ID": "ID der Base",
  "Table name": "Name der Tabelle",
  "Search the table's searchable fields": "In den durchsuchbaren Feldern der Tabelle suchen",
  "Field to sort by; a leading - sorts descending": "Feld, nach dem sortiert wird; ein vorangestelltes - sortiert absteigend",
  "Records per page": "Datensätze pro Seite",
  "Records to skip": "Zu überspringende Datensätze",
  "Show a record of a Grids v2 table": "Einen Datensatz einer Grids-v2-Tabelle anzeigen",
  "Every field with its stored value, and the revision a change names.":
    "Jedes Feld mit seinem gespeicherten Wert und die Revision, die eine Änderung nennt.",
  "Record ID": "ID des Datensatzes",
  "Create a record in a Grids v2 table": "Einen Datensatz in einer Grids-v2-Tabelle anlegen",
  "Pass the values as a JSON object keyed by field name. The table's rules check them as on the record page.":
    "Die Werte als JSON-Objekt mit Feldnamen als Schlüsseln übergeben. Die Regeln der Tabelle prüfen sie wie auf der Datensatzseite.",
  "Change fields of a record in a Grids v2 table": "Felder eines Datensatzes in einer Grids-v2-Tabelle ändern",
  "Only the fields in the JSON object change. A record changed since --revision is refused; read it again with show and repeat the change.":
    "Nur die Felder im JSON-Objekt ändern sich. Ein Datensatz, der sich seit --revision geändert hat, wird abgelehnt; ihn mit show neu lesen und die Änderung wiederholen.",
  "Revision the change was made from (from show)": "Revision, von der die Änderung ausgeht (aus show)",
  "Finalise a record of a Grids v2 table": "Einen Datensatz einer Grids-v2-Tabelle finalisieren",
  "Draws the table's next number and locks the record for good; a correction is then a reversal. --body changes fields in the same step. --expect-number refuses the step when the number drawn would differ (see next-number).":
    "Vergibt die nächste Nummer der Tabelle und sperrt den Datensatz endgültig; eine Korrektur ist danach ein Storno. --body ändert Felder im selben Schritt. --expect-number lehnt den Schritt ab, wenn die vergebene Nummer abweichen würde (siehe next-number).",
  "Number the record must receive": "Nummer, die der Datensatz erhalten muss",
  "Finalise this record and lock it for good": "Diesen Datensatz finalisieren und endgültig sperren",
  "Show the number a Grids v2 table's next finalising draws":
    "Die Nummer anzeigen, die das nächste Finalisieren einer Grids-v2-Tabelle vergibt",
  "A preview, not a reservation: someone else may finalise first. Pass it to finalize --expect-number. Needs Write.":
    "Eine Vorschau, keine Reservierung: Jemand anderes kann zuerst finalisieren. An finalize --expect-number übergeben. Braucht Schreibrecht.",
  "Show the writes of a record of a Grids v2 table, newest first":
    "Die Änderungen eines Datensatzes einer Grids-v2-Tabelle anzeigen, die neuesten zuerst",
  "One page of the record's history, also after it was deleted. --json returns each write's stored values before and after.":
    "Eine Seite des Verlaufs des Datensatzes, auch nach dem Löschen. --json liefert die gespeicherten Werte vor und nach jeder Änderung.",
  "Writes per page": "Änderungen pro Seite",
  "Cursor from the previous page: writes older than this one": "Cursor der vorigen Seite: Änderungen, die älter sind als diese",
};
