import { VERSION_RETENTION_LIMITS as limits } from "../contracts";

const messages: Record<string, [string, string]> = {
  invalid_input: ["Check your selection and the values you entered.", "Prüfe deine Auswahl und die eingegebenen Werte."],
  pdf_encrypted: [
    "The PDF is password-protected. Choose a PDF without password protection.",
    "Das PDF ist mit einem Kennwort geschützt. Wähle ein PDF ohne Kennwortschutz.",
  ],
  pdf_unreadable: [
    "The PDF could not be read. Choose an undamaged PDF.",
    "Das PDF konnte nicht gelesen werden. Wähle ein unbeschädigtes PDF.",
  ],
  pdf_too_large: [
    "The PDF action exceeds the size, page or work limit. Choose fewer pages or smaller files.",
    "Die PDF-Aktion überschreitet die Größen-, Seiten- oder Arbeitsgrenze. Wähle weniger Seiten oder kleinere Dateien.",
  ],
  pdf_not_configured: [
    "PDF processing is not configured. Ask an administrator.",
    "Die PDF-Verarbeitung ist nicht eingerichtet. Wende dich an eine Administratorin oder einen Administrator.",
  ],
  pdf_changed: [
    "A file changed while you chose its pages. Choose the pages again.",
    "Eine Datei hat sich geändert, während du ihre Seiten gewählt hast. Wähle die Seiten noch einmal.",
  ],
  pdf_busy: [
    "PDF processing is busy with another action. Try again in a moment.",
    "Die PDF-Verarbeitung ist gerade mit einer anderen Aktion beschäftigt. Versuche es gleich noch einmal.",
  ],
  pdf_failed: [
    "The PDF action could not be completed. Try again.",
    "Die PDF-Aktion konnte nicht abgeschlossen werden. Versuche es erneut.",
  ],
  activity_export_range: ["Choose a date range of at most one year.", "Wähle einen Zeitraum von höchstens einem Jahr."],
  activity_export_limit: [
    "This export contains more than 100,000 entries. Narrow the date range or filters.",
    "Der Export enthält mehr als 100.000 Einträge. Grenze den Zeitraum oder die Filter ein.",
  ],
  activity_export_failed: [
    "The export could not be completed. Try again.",
    "Der Export konnte nicht abgeschlossen werden. Versuche es erneut.",
  ],
  history_unavailable: [
    "History is available only for local Cloud storage. This area uses Unix permissions, which history cannot check.",
    "Der Verlauf ist nur für lokale Cloud-Ablagen verfügbar. Dieser Bereich verwendet Unix-Rechte, die der Verlauf nicht prüfen kann.",
  ],
  share_access_cursor_expired: [
    "The network page expired or the date range changed. Refresh the first page of link access counts.",
    "Die Netzseite ist abgelaufen oder der Zeitraum wurde geändert. Lade die erste Seite der Linkzugriffe neu.",
  ],
  invalid_activity_filter: [
    "Check the history filters and date range. Paths require a storage base; the start must not follow the end.",
    "Prüfe Verlaufsfilter und Zeitraum. Pfade brauchen eine Ablage; der Anfang darf nicht nach dem Ende liegen.",
  ],
  transfer_expired: [
    "This transfer expired. Request a new transfer from Files.",
    "Diese Übertragung ist abgelaufen. Fordere in Dateien eine neue Übertragung an.",
  ],
  machine_storage_owned: [
    "This directory belongs to a machine account. Manage its access under Machine storage.",
    "Dieses Verzeichnis gehört einem Maschinenkonto. Verwalte den Zugriff unter Maschinenablagen.",
  ],
  configuration_unreadable: [
    "Files cannot read its saved configuration. Enter the Filegate token again to replace it, or reset the configuration.",
    "Dateien kann die gespeicherte Konfiguration nicht lesen. Gib den Filegate-Token erneut ein, um sie zu ersetzen, oder setze die Konfiguration zurück.",
  ],
  share_password_required: [
    "Enter the share password to continue. If your access expired, reload this page.",
    "Gib das Freigabe-Passwort ein. Wenn dein Zugriff abgelaufen ist, lade diese Seite neu.",
  ],
  share_password_invalid: ["The password is incorrect.", "Das Passwort ist nicht korrekt."],
  idempotency_conflict: [
    "This operation ID is already bound to different parameters. Check the original operation before starting another.",
    "Diese Vorgangs-ID gehört bereits zu anderen Parametern. Prüfe den ursprünglichen Vorgang, bevor du einen neuen startest.",
  ],
  identity_changed: [
    "The Unix identity changed since this operation began. Reload the folder before starting again.",
    "Die Unix-Identität hat sich seit Beginn des Vorgangs geändert. Lade den Ordner vor einem neuen Versuch neu.",
  ],
  operation_conflict: [
    "The operation conflicts with the current storage state. Refresh the folder and check the destination before retrying.",
    "Der Vorgang passt nicht zum aktuellen Zustand der Ablage. Aktualisiere den Ordner und prüfe das Ziel vor einem neuen Versuch.",
  ],
  feature_disabled: [
    "A required Filegate root capability is disabled. Check the root configuration.",
    "Eine erforderliche Fähigkeit des Filegate-Roots ist deaktiviert. Prüfe die Root-Konfiguration.",
  ],
  execution_disabled: [
    "Enable Unix execution on this Filegate root before using FreeIPA files.",
    "Aktiviere die Unix-Ausführung dieses Filegate-Roots, bevor du FreeIPA-Dateien verwendest.",
  ],
  transfer_pending: [
    "Filegate has not confirmed this transfer. Review the operation before retrying.",
    "Filegate hat diese Übertragung nicht bestätigt. Prüfe den Vorgang vor einem neuen Versuch.",
  ],
  version_restore_changed: [
    "The file changed since this view opened. Reload its current version before restoring.",
    "Die Datei wurde seit dem Öffnen dieser Ansicht geändert. Lade den aktuellen Stand vor dem Wiederherstellen neu.",
  ],
  write_conflict: [
    "The file changed while it was being saved. Reload its current version before saving again.",
    "Die Datei wurde während des Speicherns geändert. Lade den aktuellen Stand vor einem neuen Speicherversuch.",
  ],
  cursor_invalid: [
    "The folder or filters changed. Reload the first page.",
    "Der Ordner oder die Filter wurden geändert. Lade die erste Seite neu.",
  ],
  index_disabled: [
    "The index is disabled in this Filegate root configuration.",
    "Der Index ist in der Konfiguration dieses Filegate-Roots deaktiviert.",
  ],
  operation_busy: [
    "Another operation is running on this root. Try again shortly.",
    "Für diesen Root läuft bereits eine Aktion. Bitte gleich erneut versuchen.",
  ],
  operation_pending: [
    "A pending operation must be retried before this directory can be changed.",
    "Zuerst den ausstehenden Vorgang für dieses Verzeichnis erneut ausführen.",
  ],
  source_changed: [
    "This entry has changed in the meantime. Check what is there now, then confirm the action again.",
    "Dieser Eintrag hat sich inzwischen geändert. Prüfe, was jetzt dort liegt, und bestätige die Aktion dann neu.",
  ],
  configuration_changed: [
    "The operation belongs to a different storage configuration. Restore that configuration before retrying.",
    "Der Vorgang gehört zu einer anderen Ablagenkonfiguration. Vor einem neuen Versuch diese Konfiguration wiederherstellen.",
  ],
  confirmation_mismatch: [
    "Enter the complete displayed path to confirm permanent deletion or restoration.",
    "Zur Bestätigung den vollständigen angezeigten Pfad eingeben.",
  ],
  archive_not_private: [
    "The archive container is not exclusively accessible to the Filegate service. Check ownership and permissions.",
    "Der Archivcontainer ist nicht ausschließlich für den Filegate-Dienst zugänglich. Eigentümer und Rechte prüfen.",
  ],
  path_conflict: [
    "The target path already exists. Existing contents were not replaced.",
    "Der Zielpfad existiert bereits. Vorhandene Inhalte wurden nicht ersetzt.",
  ],
  retired: [
    "This directory is retired or archived. Restore it explicitly before reusing it.",
    "Dieses Verzeichnis ist stillgelegt oder archiviert. Vor erneuter Nutzung ausdrücklich wiederherstellen.",
  ],
  identity_unknown: [
    "The authoritative identity could not be verified. Check the identity provider before retrying.",
    "Die maßgebliche Identität konnte nicht geprüft werden. Vor einem neuen Versuch den Identitätsanbieter prüfen.",
  ],

  local_linux_disabled: [
    "Enable local Linux identities, or choose object storage for new Cloud storage in the Files settings.",
    "Aktiviere lokale Linux-Identitäten oder wähle in den Einstellungen von Dateien den Objektspeicher für neue Cloud-Ablagen.",
  ],
  freeipa_disabled: ["Enable FreeIPA before enabling FreeIPA files.", "Aktiviere FreeIPA, bevor du FreeIPA-Dateien aktivierst."],
  invalid_configuration: ["Check the Filegate URL and storage configuration.", "Prüfe Filegate-URL und Ablagenkonfiguration."],
  versions_last: [
    `Versions, last versions: enter a whole number from ${limits.last.min} to ${limits.last.max}.`,
    `Versionen, letzte Versionen: Gib eine ganze Zahl von ${limits.last.min} bis ${limits.last.max} ein.`,
  ],
  versions_days: [
    `Versions, days: enter a whole number from ${limits.days.min} to ${limits.days.max}.`,
    `Versionen, Tage: Gib eine ganze Zahl von ${limits.days.min} bis ${limits.days.max} ein.`,
  ],
  versions_weeks: [
    `Versions, weeks: enter a whole number from ${limits.weeks.min} to ${limits.weeks.max}.`,
    `Versionen, Wochen: Gib eine ganze Zahl von ${limits.weeks.min} bis ${limits.weeks.max} ein.`,
  ],
  versions_months: [
    `Versions, months: enter a whole number from ${limits.months.min} to ${limits.months.max}.`,
    `Versionen, Monate: Gib eine ganze Zahl von ${limits.months.min} bis ${limits.months.max} ein.`,
  ],
  versions_changed: [
    "Somebody changed the numbers of the versions meanwhile, so this request saved nothing. Read the settings again before you save.",
    "Jemand hat die Zahlen der Versionen inzwischen geändert, deshalb hat diese Anfrage nichts gespeichert. Lies die Einstellungen neu, bevor du speicherst.",
  ],
  root_target_required: [
    "Use the storage-root entry ref from bases.list as the target and put the folder in path.",
    "Verwende den Wurzelverweis aus bases.list als Ziel und gib den Ordner in path an.",
  ],
  invalid_path: [
    "Use a relative path without empty, parent or private segments.",
    "Verwende einen relativen Pfad ohne leere, übergeordnete oder private Abschnitte.",
  ],
  overlapping_paths: [
    "Home, group and archive paths must not overlap.",
    "Nutzer-, Gruppen- und Archivpfade dürfen sich nicht überschneiden.",
  ],
  overlapping_roots: ["Choose separate Filegate roots for Cloud and FreeIPA.", "Wähle getrennte Filegate-Roots für Cloud und FreeIPA."],
  not_configured: [
    "The storage chosen for Files is not connected. Enter the Filegate URL and token, or connect object storage for local accounts.",
    "Der für Dateien gewählte Speicher ist nicht verbunden. Trage Filegate-URL und Token ein oder verbinde für lokale Konten den Objektspeicher.",
  ],
  editor_disabled: [
    "Document editing is not configured for this Cloud.",
    "Die Dokumentbearbeitung ist in dieser Cloud nicht konfiguriert.",
  ],
  activity_scope_missing: [
    "Files could not complete this operation. Try again.",
    "Dateien konnte diese Aktion nicht abschließen. Versuche es erneut.",
  ],
  activity_scope_mismatch: [
    "Files could not complete this operation. Try again.",
    "Dateien konnte diese Aktion nicht abschließen. Versuche es erneut.",
  ],
  internal: [
    "Files hit an unexpected error. The server log has the details.",
    "In Files ist ein unerwarteter Fehler aufgetreten. Details stehen im Server-Log.",
  ],
  template_missing: [
    "The document template is missing from this Cloud installation. Ask the operator to rebuild the Files image.",
    "Die Dokumentvorlage fehlt in dieser Cloud-Installation. Bitte den Betreiber, das Files-Image neu zu bauen.",
  ],
  editor_unsupported: ["This file type cannot be edited in the browser.", "Dieser Dateityp kann nicht im Browser bearbeitet werden."],
  editor_unavailable: [
    "The document editor is not reachable. Try again later.",
    "Der Dokumenteditor ist nicht erreichbar. Bitte später erneut versuchen.",
  ],
  archive_limited: [
    "This folder holds too many entries to check for a download. Download smaller folders instead.",
    "Dieser Ordner enthält zu viele Einträge für eine Download-Prüfung. Lade kleinere Ordner herunter.",
  ],
  tags_full: [
    "This entry already has 100 tags. Remove a tag before adding another.",
    "Dieser Eintrag hat bereits 100 Tags. Entferne zuerst einen Tag.",
  ],
  favorites_full: [
    "You have reached the maximum number of favorites. Remove one first.",
    "Du hast die Höchstzahl an Favoriten erreicht. Entferne zuerst einen.",
  ],
  preview_too_large: ["The file is too large for a preview.", "Die Datei ist für eine Vorschau zu groß."],
  preview_failed: ["The preview could not be created. Try again.", "Die Vorschau konnte nicht erstellt werden. Versuche es erneut."],
  preview_unsupported: ["This file has no supported preview.", "Für diese Datei ist keine Vorschau verfügbar."],
  inbox_file_limit: ["This file exceeds the inbox's file-size limit.", "Diese Datei überschreitet die Dateigrößengrenze des Eingangs."],
  inbox_total_limit: ["The inbox's total upload budget is exhausted.", "Das gesamte Upload-Budget des Eingangs ist ausgeschöpft."],
  inbox_invalid_limits: [
    "The per-file limit must not exceed the total limit.",
    "Die Dateigrößengrenze darf die Gesamtgrenze nicht überschreiten.",
  ],
  receipt_unknown: [
    "The upload receipt is unavailable. Its result is unconfirmed. Try again to check the same upload.",
    "Der Upload-Beleg ist nicht verfügbar. Das Ergebnis ist unbestätigt. Versuche es erneut, um denselben Upload zu prüfen.",
  ],
  upload_uncertain: [
    "The upload result cannot be confirmed yet. Its reserved space remains counted.",
    "Das Upload-Ergebnis ist noch nicht bestätigt. Der reservierte Speicher bleibt angerechnet.",
  ],
  upload_changed: [
    "This upload no longer matches its original target or size.",
    "Dieser Upload passt nicht mehr zu seinem ursprünglichen Ziel oder seiner Größe.",
  ],
  invalid_size: [
    "Use a non-negative whole number of bytes within the supported range.",
    "Verwende eine nicht negative ganze Bytezahl im unterstützten Bereich.",
  ],
  preview_busy: [
    "Other previews are being generated. Try again shortly.",
    "Andere Vorschauen werden gerade erstellt. Bitte gleich erneut versuchen.",
  ],
  location_key_required: [
    "This storage is in object storage, and the request does not say which storage was shown. Read the inventory again, then confirm the deletion with its locationKey (--location-key in the CLI).",
    "Diese Ablage liegt im Objektspeicher, und die Anfrage nennt nicht, welche Ablage angezeigt wurde. Lies den Bestand neu und bestätige die Löschung mit dessen locationKey (--location-key in der CLI).",
  ],
  binding_changed: [
    "The storage binding changed. Check the original storage before retrying.",
    "Die Ablagenzuordnung hat sich geändert. Prüfe vor dem Wiederholen die ursprüngliche Ablage.",
  ],
  operation_unresolved: [
    "The operation's outcome is not confirmed. Review the current files before retrying.",
    "Das Ergebnis des Vorgangs ist noch unklar. Prüfe vor dem Wiederholen den aktuellen Dateibestand.",
  ],
  restore_destination_required: [
    "Choose a restore destination; the original path is unknown.",
    "Wähle ein Wiederherstellungsziel; der ursprüngliche Pfad ist unbekannt.",
  ],
  invalid_selection: ["Select between one and 100 entries.", "Wähle zwischen einem und 100 Einträgen."],
  inbox_busy: [
    "This inbox is receiving too many uploads at once. Try again in a moment.",
    "Dieser Eingang erhält gerade zu viele Uploads gleichzeitig. Bitte gleich erneut versuchen.",
  ],
  invalid_cursor: [
    "The page cursor is not valid. Start again from the first page.",
    "Der Seiten-Cursor ist ungültig. Beginne wieder bei der ersten Seite.",
  ],
  area_disabled: ["This storage area is disabled.", "Dieser Dateibereich ist deaktiviert."],
  forbidden: ["You do not have permission to read this path.", "Du hast keine Leseberechtigung für diesen Pfad."],
  account_not_shareable: [
    "Nothing here can be shared with this service account. Choose an active service account of the organization or of Code.",
    "Mit diesem Dienstkonto lässt sich hier nichts teilen. Wähle ein aktives Dienstkonto der Organisation oder von Code.",
  ],
  account_owner_does_not_manage: [
    "This account belongs to a person who does not manage this through a share, so it cannot be added. Administering Cloud does not count.",
    "Dieses Konto gehört einer Person, die das hier nicht über eine Freigabe verwaltet. Deshalb lässt es sich nicht hinzufügen. Cloud zu administrieren zählt nicht.",
  ],
  key_ended: [
    "The key behind this no longer works here. Start again with a key that works.",
    "Der Schlüssel dahinter funktioniert hier nicht mehr. Fang mit einem gültigen Schlüssel noch einmal an.",
  ],
  grant_refused: [
    "This person, group or service account cannot get this permission. Choose another entry or a lower permission.",
    "Diese Person, Gruppe oder dieses Dienstkonto kann dieses Recht nicht bekommen. Wähle einen anderen Eintrag oder ein kleineres Recht.",
  ],
  create_forbidden: ["You do not have permission to create folders here.", "Du darfst hier keine Ordner anlegen."],
  reserved_path: [
    "This reserved path is not available in the file browser.",
    "Dieser reservierte Pfad ist im Dateibrowser nicht zugänglich.",
  ],
  identity_incomplete: ["The required Unix identity is incomplete.", "Die erforderliche Unix-Identität ist unvollständig."],
  binding_conflict: [
    "This path is already assigned to another identity or location.",
    "Dieser Pfad ist bereits einer anderen Identität oder einem anderen Speicherort zugeordnet.",
  ],
  ownership_mismatch: [
    "Directory ownership does not match the account's Unix identity.",
    "Die Verzeichnisrechte passen nicht zur Unix-Identität des Kontos.",
  ],
  unassigned: ["An administrator must assign this directory first.", "Die Administration muss dieses Verzeichnis zuerst zuordnen."],
  not_directory: ["The selected path is not a directory.", "Der ausgewählte Pfad ist kein Verzeichnis."],
  not_file: ["Select one file to download.", "Wähle eine einzelne Datei zum Herunterladen."],
  not_pdf: ["This file is not a PDF, so it can only be downloaded.", "Diese Datei ist kein PDF und kann nur heruntergeladen werden."],
  not_found: ["The requested path or identity was not found.", "Der angeforderte Pfad oder die Identität wurde nicht gefunden."],
  insufficient_space: [
    "The storage does not have enough free space for this file.",
    "Die Ablage hat nicht genug freien Speicherplatz für diese Datei.",
  ],
  file_too_large: [
    "This file is larger than this Cloud allows. Ask the administration to raise the limit.",
    "Diese Datei ist größer, als diese Cloud erlaubt. Bitte die Administration, die Grenze zu erhöhen.",
  ],
  upload_closed: ["This upload is no longer open. Start it again.", "Dieser Upload ist nicht mehr offen. Starte ihn erneut."],
  upload_incomplete: ["The upload has not transferred all data yet.", "Der Upload hat noch nicht alle Daten übertragen."],
  move_into_self: [
    "A folder cannot be moved or copied into itself.",
    "Ein Ordner kann nicht in sich selbst verschoben oder kopiert werden.",
  ],
  different_storage: [
    "These two areas keep their files in different storage. Download the file and upload it there.",
    "Die beiden Ablagen liegen auf verschiedenen Speichern. Lade die Datei herunter und lade sie dort hoch.",
  ],
  versioning_disabled: ["Versions are not enabled for this storage.", "Für diese Ablage sind Versionen nicht aktiviert."],
  search_limited: [
    "This search takes too long. Search in a smaller folder, add a filter, or search exact names.",
    "Diese Suche dauert zu lange. Suche in einem kleineren Ordner, setze einen Filter oder suche nach genauen Namen.",
  ],
  search_busy: [
    "Storage is busy with other searches. Try again in a moment.",
    "Die Ablage ist mit anderen Suchen beschäftigt. Versuche es gleich noch einmal.",
  ],
};
export function errorMessage(code: string, locale: string): string {
  return (messages[code] ?? [
    "Storage is currently unavailable. Try again after checking the connection.",
    "Die Ablage ist derzeit nicht verfügbar. Bitte Verbindung prüfen und erneut versuchen.",
  ])[locale.startsWith("de") ? 1 : 0]!;
}

/** Source names are plain text, never renderer diagnostics or markup. */
export function pdfErrorMessage(code: string, locale: string, path: string): string {
  const name = path.split("/").at(-1)!;
  if (code === "pdf_encrypted")
    return locale.startsWith("de") ? `„${name}“ ist mit einem Kennwort geschützt.` : `“${name}” is password-protected.`;
  if (code === "pdf_unreadable")
    return locale.startsWith("de") ? `„${name}“ konnte nicht als PDF gelesen werden.` : `“${name}” could not be read as a PDF.`;
  if (code === "pdf_changed")
    return locale.startsWith("de")
      ? `„${name}“ hat sich geändert. Wähle die Seiten noch einmal.`
      : `“${name}” changed. Choose the pages again.`;
  return errorMessage(code, locale);
}

/** Public share failures offer recovery appropriate for a visitor. */
export function publicErrorMessage(code: string, locale: string): string {
  if (code === "configuration_unreadable")
    return locale.startsWith("de")
      ? "Dateien ist derzeit nicht verfügbar. Wende dich an eine Administratorin oder einen Administrator."
      : "Files is not available right now. Ask an administrator.";
  return errorMessage(code, locale);
}
