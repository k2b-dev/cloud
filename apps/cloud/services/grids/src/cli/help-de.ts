/** German help text for `cld grids`, keyed by the English text. `cli.test.ts` requires an entry for every help string. */
export const GRIDS_CLI_HELP_DE: Readonly<Record<string, string>> = {
  "Work with the records of Grids bases and who may open them through the Grids HTTP API.":
    "Mit den Datensätzen von Grids-Basen und damit, wer sie öffnen darf, über die Grids-HTTP-API arbeiten.",
  "Read, create, change, and finalise records of Grids tables": "Datensätze von Grids-Tabellen lesen, anlegen, ändern und finalisieren",
  "List records of a Grids table": "Datensätze einer Grids-Tabelle auflisten",
  "One page of records, newest first unless --sort says otherwise. --json returns every field, the people named and the counts.":
    "Eine Seite Datensätze, die neuesten zuerst, sofern --sort nichts anderes sagt. --json liefert alle Felder, die genannten Personen und die Anzahlen.",
  "Base ID": "ID der Base",
  "Table name": "Name der Tabelle",
  "Search the table's searchable fields": "In den durchsuchbaren Feldern der Tabelle suchen",
  "Field to sort by; a leading - sorts descending": "Feld, nach dem sortiert wird; ein vorangestelltes - sortiert absteigend",
  "Records per page": "Datensätze pro Seite",
  "Records to skip": "Zu überspringende Datensätze",
  "Show a record of a Grids table": "Einen Datensatz einer Grids-Tabelle anzeigen",
  "Every field with its stored value, and the revision a change names.":
    "Jedes Feld mit seinem gespeicherten Wert und die Revision, die eine Änderung nennt.",
  "Record ID": "ID des Datensatzes",
  "Create a record in a Grids table": "Einen Datensatz in einer Grids-Tabelle anlegen",
  "Pass the values as a JSON object keyed by field name. The table's rules check them as on the record page.":
    "Die Werte als JSON-Objekt mit Feldnamen als Schlüsseln übergeben. Die Regeln der Tabelle prüfen sie wie auf der Datensatzseite.",
  "Change fields of a record in a Grids table": "Felder eines Datensatzes in einer Grids-Tabelle ändern",
  "Only the fields in the JSON object change. A record changed since --revision is refused; read it again with show and repeat the change.":
    "Nur die Felder im JSON-Objekt ändern sich. Ein Datensatz, der sich seit --revision geändert hat, wird abgelehnt; ihn mit show neu lesen und die Änderung wiederholen.",
  "Revision the change was made from (from show)": "Revision, von der die Änderung ausgeht (aus show)",
  "Finalise a record of a Grids table": "Einen Datensatz einer Grids-Tabelle finalisieren",
  "Draws the table's next number and locks the record for good; a correction is then a reversal. --body changes fields in the same step. --expect-number refuses the step when the number drawn would differ (see next-number).":
    "Vergibt die nächste Nummer der Tabelle und sperrt den Datensatz endgültig; eine Korrektur ist danach ein Storno. --body ändert Felder im selben Schritt. --expect-number lehnt den Schritt ab, wenn die vergebene Nummer abweichen würde (siehe next-number).",
  "Number the record must receive": "Nummer, die der Datensatz erhalten muss",
  "Finalise this record and lock it for good": "Diesen Datensatz finalisieren und endgültig sperren",
  "Show the number a Grids table's next finalising draws": "Die Nummer anzeigen, die das nächste Finalisieren einer Grids-Tabelle vergibt",
  "A preview, not a reservation: someone else may finalise first. Pass it to finalize --expect-number. Needs Write.":
    "Eine Vorschau, keine Reservierung: Jemand anderes kann zuerst finalisieren. An finalize --expect-number übergeben. Braucht Schreibrecht.",
  "Show the writes of a record of a Grids table, newest first":
    "Die Änderungen eines Datensatzes einer Grids-Tabelle anzeigen, die neuesten zuerst",
  "One page of the record's history, also after it was deleted. --json returns each write's stored values before and after.":
    "Eine Seite des Verlaufs des Datensatzes, auch nach dem Löschen. --json liefert die gespeicherten Werte vor und nach jeder Änderung.",
  "Writes per page": "Änderungen pro Seite",
  "Cursor from the previous page: writes older than this one": "Cursor der vorigen Seite: Änderungen, die älter sind als diese",
  "List, grant, change, and revoke who may open a Grids base": "Auflisten, vergeben, ändern und entziehen, wer eine Grids-Base öffnen darf",
  "List direct base grants": "Direkte Zugriffe auf die Base auflisten",
  "Shows the same direct access entries as the Cloud PermissionEditor. Inherited/effective access is intentionally not expanded here.":
    "Zeigt dieselben direkten Zugriffseinträge wie der Berechtigungsdialog von Cloud. Geerbter oder wirksamer Zugriff wird hier bewusst nicht aufgelöst.",
  "Also show grants of service accounts that belong to an object or an app, such as API keys.":
    "Auch Zugriffe von Dienstkonten anzeigen, die zu einem Objekt oder einer App gehören, etwa von API-Schlüsseln.",
  "Grant direct base access": "Direkten Zugriff auf die Base vergeben",
  "Creates a new direct grant. Only you can add your own service account, where you manage access yourself, and it never gets `admin`; if its grant is paused, it counts again. If the principal already has a direct grant that counts, use `access set` to update it idempotently: an app can refuse a second one with 409.":
    "Legt einen neuen direkten Zugriff an. Dein eigenes Dienstkonto kannst nur du hinzufügen, und zwar dort, wo du den Zugriff selbst verwaltest. `admin` bekommt es nie. Ruht sein Zugriff, gilt er wieder. Hat der Prinzipal schon einen direkten Zugriff, der gilt, ändert `access set` ihn idempotent: Eine App kann einen zweiten mit 409 ablehnen.",
  "User id, uid, email, or exact display name": "Benutzer-ID, UID, E-Mail oder exakter Anzeigename",
  "Group id, exact identifier or display label": "Gruppen-ID, exakter Bezeichner oder Anzeigename",
  "Service account ID, exact name (your own accounts too), or Code handle in this target":
    "ID des Dienstkontos, exakter Name (auch deiner eigenen Konten) oder Code-Handle in diesem Ziel",
  "Signed-in users, including guests": "Angemeldete Benutzer, auch Gäste",
  "Permission to grant. Allowed: read, write, admin": "Zu vergebendes Recht. Erlaubt: read, write, admin",
  "Create or update direct base access": "Direkten Zugriff auf die Base anlegen oder ändern",
  "Idempotent agent-friendly command: with --access-id it patches that entry; otherwise it resolves the principal, updates an existing direct grant, or creates one. A paused grant of your own service account is granted again, as with `access grant`. With --access-id, everybody else only changes its level, and it stays paused.":
    "Idempotenter Befehl für Agenten: Mit --access-id ändert er diesen Eintrag; sonst löst er den Prinzipal auf, ändert dessen direkten Zugriff oder legt einen an. Einen ruhenden Zugriff deines eigenen Dienstkontos vergibt er neu, wie `access grant`. Alle anderen ändern mit --access-id nur seine Stufe, und er ruht weiter.",
  "Access entry id from `access list`": "ID des Zugriffseintrags aus `access list`",
  "Permission to set. Allowed: read, write, admin": "Zu setzendes Recht. Erlaubt: read, write, admin",
  "Revoke direct base access": "Direkten Zugriff auf die Base entziehen",
  "Deletes one direct grant. Pass --access-id from `access list`, or pass exactly one principal flag to resolve the matching direct grant.":
    "Löscht einen direkten Zugriff. --access-id aus `access list` übergeben oder genau ein Prinzipal-Flag, das den passenden direkten Zugriff findet.",
  "Confirm access revocation": "Entzug des Zugriffs bestätigen",
  "Search principals for access grants": "Prinzipale für Zugriffe suchen",
  "Uses the same `/api/accounts/entities` principal search endpoint as the Cloud PermissionEditor.":
    "Nutzt dieselbe Prinzipalsuche `/api/accounts/entities` wie der Berechtigungsdialog von Cloud.",
  "Search text; exact names are safest for grant/set commands.": "Suchtext; exakte Namen sind für grant und set am sichersten.",
  "Comma-separated principal kinds. Allowed: user, group, service_account":
    "Kommagetrennte Prinzipalarten. Erlaubt: user, group, service_account",
  "Page number": "Seitennummer",
  "Items per page": "Einträge pro Seite",
};
