import { fail, i18n, type Result, type ServiceError } from "@k2b/stdlib";

const megabytes = (bytes: number) => Math.floor(bytes / 1024 ** 2);

/** Why something about files and folders was refused, in the language of the request. The codes are for programs. */
export const refusalMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      NOT_FOUND: "This file or folder does not exist, or you have no access to it.",
      FORBIDDEN: "Changing files and folders in this storage is not possible, because you may only read there.",
      STORAGE_NOT_FOUND: "This storage does not exist, or you have no access to it.",
      ONLY_MANAGERS: "This is not possible, because you do not manage this storage. Ask somebody who manages it.",
      ONLY_ADMINISTRATORS: "This is not possible, because only administrators may do it.",
      CREDENTIAL_TOO_SMALL: "This is not possible, because this credential may not use Files.",
      ACCOUNT_ENDED: "This failed, because your account can no longer be used. Nothing was changed. Ask an administrator.",
      SIGNED_OUT: "This failed, because your sign-in has ended in the meantime. Nothing was changed. Sign in again.",
      NO_ACCESS: "This failed, because you may no longer use the application Files. Nothing was changed. Ask an administrator.",
      NAME_EMPTY: "This name is not possible, because it has no visible characters. Enter a name.",
      NAME_SLASH: "This name is not possible, because it contains a slash (/). Use another character.",
      NAME_DOTS: 'The names "." and ".." are not possible, because they stand for folders. Enter another name.',
      NAME_CONTROL: "This name is not possible, because it contains characters that cannot be shown, such as a line break. Remove them.",
      NAME_LONG: ({ bytes, limit }: { bytes: number; limit: number }) =>
        `This name is not possible, because it has ${bytes} bytes and at most ${limit} are allowed. Letters with accents and emojis count more than once. Use a shorter name.`,
      STORAGE_NAME_LONG: ({ limit }: { limit: number }) =>
        `This name is not possible, because a storage name can have at most ${limit} characters. Use a shorter name.`,
      PERSONAL_STORAGE: "My files cannot be shared, renamed, or deleted.",
      STORAGE_DELETED: "This is not possible, because the storage is deleted. Restore it first.",
      NOT_DELETED: "This storage is back already. There is nothing left to restore.",
      CREATED_BEFORE: ({ name }: { name: string }) =>
        `Your first attempt has already created the storage “${name}”, with the name and the people you had chosen then. What you changed afterwards was not applied. Check who has access.`,
      ONLY_MANAGERS_SHARE:
        "Sharing is not possible, because this credential may not manage storages. Create the storage without sharing it.",
      ACCESS_TWICE:
        "Every person, group and service account can be in the list once, and you are in it already. Remove what is there twice.",
      ACCESS_GONE: "Somebody in the list has no account any more or is locked, or the group is gone. Remove the entry and try again.",
      ACCESS_EXISTS: "This person, group or service account already has access. Change their permission instead.",
      ACCESS_BUSY: "This failed, because accounts or groups are being changed at this moment. Nothing was changed. Try again.",
      RECIPIENT_GONE:
        "This is not possible, because this account is locked, or the account or group does not exist any more. Choose somebody else.",
      ENTRY_GONE: "This is not possible, because this access has been removed already.",
      CANNOT_MANAGE:
        "This account or group cannot manage a storage: it is locked or has ended, has no members, or its credential does not allow it. Choose somebody else.",
      HAS_MANAGER: "This is not possible, because the storage already has a manager. Ask them.",
      OWN_ACCESS: "Administrators cannot make themselves the manager. Choose somebody else.",
      NOT_ABANDONED: "Only My files of a deleted account can be handed over.",
      NAME_TAKEN: "A file or folder with this name already exists in this folder. Use another name.",
      NO_CURSOR: "This list cannot be continued from here. Load it again.",
      NOT_A_FOLDER: "This is not possible, because the target is a file. Choose a folder.",
      NOT_A_FILE: "This is not possible, because a folder has no content of its own. Choose a file.",
      TOP_FOLDER: "This is not possible with the storage itself. Choose a file or folder in it.",
      INTO_ITSELF: "Moving is not possible, because the target is the folder itself or lies in it. Choose another folder.",
      TOO_MANY_LEVELS: ({ limit }: { limit: number }) =>
        `This is not possible, because folders can be nested at most ${limit} levels deep. Choose a folder further up.`,
      TOO_MANY_TO_COPY: ({ limit }: { limit: number }) =>
        `Copying is not possible, because the folder holds more than ${limit.toLocaleString("en")} files and folders. Copy its subfolders one by one.`,
      TOO_MANY_TO_MOVE: ({ limit }: { limit: number }) =>
        `Moving to another storage is not possible, because the folder holds more than ${limit.toLocaleString("en")} files and folders. Move its subfolders one by one.`,
      VERSION_CONFLICT: "Replacing failed, because the file has changed in the meantime. Look at the current version, then try again.",
      TOO_LARGE: ({ bytes }: { bytes: number }) =>
        `Uploading is not possible, because the file is larger than ${megabytes(bytes)} MB. Choose a smaller file.`,
      INCOMPLETE: "Uploading failed, because the file did not arrive completely. Upload it again.",
      EXPIRED: "Uploading failed, because it took too long. Upload the file again.",
      STORE_UNAVAILABLE: "Uploading failed, because the object storage does not answer. Nothing was changed. Try again later.",
      CONTENT_UNAVAILABLE: "Opening the file failed, because the object storage does not answer. Try again later.",
      BUSY: "This failed, because the file or folder is being moved. Nothing was changed. Try again.",
    },
    de: {
      NOT_FOUND: "Diese Datei oder dieser Ordner existiert nicht, oder du hast keinen Zugriff darauf.",
      FORBIDDEN: "Dateien und Ordner in dieser Ablage zu ändern ist nicht möglich, weil du dort nur lesen darfst.",
      STORAGE_NOT_FOUND: "Diese Ablage existiert nicht, oder du hast keinen Zugriff darauf.",
      ONLY_MANAGERS: "Das ist nicht möglich, weil du diese Ablage nicht verwaltest. Frage jemanden, der sie verwaltet.",
      ONLY_ADMINISTRATORS: "Das ist nicht möglich, weil es nur die Administration darf.",
      CREDENTIAL_TOO_SMALL: "Das ist nicht möglich, weil dieser Zugangsschlüssel Dateien nicht verwenden darf.",
      ACCOUNT_ENDED:
        "Das ist fehlgeschlagen, weil dein Konto nicht mehr verwendet werden kann. Es wurde nichts geändert. Frage die Administration.",
      SIGNED_OUT: "Das ist fehlgeschlagen, weil deine Anmeldung inzwischen beendet ist. Es wurde nichts geändert. Melde dich neu an.",
      NO_ACCESS:
        "Das ist fehlgeschlagen, weil du die Anwendung Dateien nicht mehr verwenden darfst. Es wurde nichts geändert. Frage die Administration.",
      NAME_EMPTY: "Dieser Name ist nicht möglich, weil er keine sichtbaren Zeichen hat. Gib einen Namen ein.",
      NAME_SLASH: "Dieser Name ist nicht möglich, weil er einen Schrägstrich (/) enthält. Verwende ein anderes Zeichen.",
      NAME_DOTS: "Die Namen „.“ und „..“ sind nicht möglich, weil sie für Ordner stehen. Gib einen anderen Namen ein.",
      NAME_CONTROL:
        "Dieser Name ist nicht möglich, weil er Zeichen enthält, die sich nicht anzeigen lassen, zum Beispiel einen Zeilenumbruch. Entferne sie.",
      NAME_LONG: ({ bytes, limit }) =>
        `Dieser Name ist nicht möglich, weil er ${bytes} Bytes hat und höchstens ${limit} erlaubt sind. Umlaute und Emojis zählen mehrfach. Verwende einen kürzeren Namen.`,
      STORAGE_NAME_LONG: ({ limit }) =>
        `Dieser Name ist nicht möglich, weil der Name einer Ablage höchstens ${limit} Zeichen haben kann. Verwende einen kürzeren Namen.`,
      PERSONAL_STORAGE: "„Meine Dateien“ lassen sich nicht teilen, umbenennen oder löschen.",
      STORAGE_DELETED: "Das ist nicht möglich, weil die Ablage gelöscht ist. Hole sie zuerst zurück.",
      NOT_DELETED: "Diese Ablage ist schon wieder da. Es gibt nichts mehr zurückzuholen.",
      CREATED_BEFORE: ({ name }) =>
        `Dein erster Versuch hat die Ablage „${name}“ schon angelegt, mit dem Namen und den Personen von damals. Was du danach geändert hast, gilt nicht. Prüfe, wer Zugriff hat.`,
      ONLY_MANAGERS_SHARE:
        "Teilen ist nicht möglich, weil dieser Zugangsschlüssel keine Ablagen verwalten darf. Lege die Ablage an, ohne sie zu teilen.",
      ACCESS_TWICE:
        "Jede Person, jede Gruppe und jedes Dienstkonto steht nur einmal in der Liste, und du stehst schon darin. Entferne, was doppelt ist.",
      ACCESS_GONE:
        "Jemand aus der Liste hat kein Konto mehr oder ist gesperrt, oder die Gruppe gibt es nicht mehr. Entferne den Eintrag und versuche es noch einmal.",
      ACCESS_EXISTS: "Diese Person, Gruppe oder dieses Dienstkonto hat schon Zugriff. Ändere stattdessen das Recht.",
      ACCESS_BUSY:
        "Das ist fehlgeschlagen, weil gerade Konten oder Gruppen geändert werden. Es wurde nichts geändert. Versuche es noch einmal.",
      RECIPIENT_GONE:
        "Das ist nicht möglich, weil dieses Konto gesperrt ist oder es das Konto oder die Gruppe nicht mehr gibt. Wähle jemand anderen.",
      ENTRY_GONE: "Das ist nicht möglich, weil dieser Zugriff schon entfernt ist.",
      CANNOT_MANAGE:
        "Dieses Konto oder diese Gruppe kann keine Ablage verwalten: gesperrt oder abgelaufen, ohne Mitglieder, oder der Zugangsschlüssel erlaubt es nicht. Wähle jemand anderen.",
      HAS_MANAGER: "Das ist nicht möglich, weil schon jemand diese Ablage verwaltet. Frage dort nach.",
      OWN_ACCESS: "Administratoren können sich nicht selbst zum Verwalter machen. Wähle jemand anderen.",
      NOT_ABANDONED: "Nur „Meine Dateien“ eines gelöschten Kontos lassen sich übergeben.",
      NAME_TAKEN: "In diesem Ordner gibt es schon eine Datei oder einen Ordner mit diesem Namen. Verwende einen anderen Namen.",
      NO_CURSOR: "Diese Liste lässt sich von hier nicht fortsetzen. Lade sie neu.",
      NOT_A_FOLDER: "Das ist nicht möglich, weil das Ziel eine Datei ist. Wähle einen Ordner.",
      NOT_A_FILE: "Das ist nicht möglich, weil ein Ordner keinen eigenen Inhalt hat. Wähle eine Datei.",
      TOP_FOLDER: "Das ist mit der Ablage selbst nicht möglich. Wähle eine Datei oder einen Ordner darin.",
      INTO_ITSELF: "Verschieben ist nicht möglich, weil das Ziel der Ordner selbst ist oder in ihm liegt. Wähle einen anderen Ordner.",
      TOO_MANY_LEVELS: ({ limit }) =>
        `Das ist nicht möglich, weil Ordner höchstens ${limit} Ebenen tief liegen können. Wähle einen Ordner weiter oben.`,
      TOO_MANY_TO_COPY: ({ limit }) =>
        `Kopieren ist nicht möglich, weil der Ordner mehr als ${limit.toLocaleString("de")} Dateien und Ordner enthält. Kopiere die Unterordner einzeln.`,
      TOO_MANY_TO_MOVE: ({ limit }) =>
        `Verschieben in eine andere Ablage ist nicht möglich, weil der Ordner mehr als ${limit.toLocaleString("de")} Dateien und Ordner enthält. Verschiebe die Unterordner einzeln.`,
      VERSION_CONFLICT:
        "Ersetzen fehlgeschlagen, weil sich die Datei inzwischen geändert hat. Sieh dir die aktuelle Version an und versuche es dann noch einmal.",
      TOO_LARGE: ({ bytes }) =>
        `Hochladen ist nicht möglich, weil die Datei größer als ${megabytes(bytes)} MB ist. Wähle eine kleinere Datei.`,
      INCOMPLETE: "Hochladen fehlgeschlagen, weil die Datei nicht vollständig angekommen ist. Lade sie noch einmal hoch.",
      EXPIRED: "Hochladen fehlgeschlagen, weil es zu lange gedauert hat. Lade die Datei noch einmal hoch.",
      STORE_UNAVAILABLE:
        "Hochladen fehlgeschlagen, weil der Objektspeicher nicht antwortet. Es wurde nichts geändert. Versuche es später noch einmal.",
      CONTENT_UNAVAILABLE: "Öffnen fehlgeschlagen, weil der Objektspeicher nicht antwortet. Versuche es später noch einmal.",
      BUSY: "Das ist fehlgeschlagen, weil die Datei oder der Ordner gerade verschoben wird. Es wurde nichts geändert. Versuche es noch einmal.",
    },
  },
});

type Messages = ReturnType<typeof refusalMessages.resolve>["t"];
type Code = keyof Messages;

const statuses: Record<Code, ServiceError["status"]> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  STORAGE_NOT_FOUND: 404,
  ONLY_MANAGERS: 403,
  ONLY_ADMINISTRATORS: 403,
  CREDENTIAL_TOO_SMALL: 403,
  ACCOUNT_ENDED: 403,
  SIGNED_OUT: 401,
  NO_ACCESS: 403,
  NAME_EMPTY: 400,
  NAME_SLASH: 400,
  NAME_DOTS: 400,
  NAME_CONTROL: 400,
  NAME_LONG: 400,
  STORAGE_NAME_LONG: 400,
  PERSONAL_STORAGE: 409,
  STORAGE_DELETED: 409,
  NOT_DELETED: 409,
  CREATED_BEFORE: 409,
  ONLY_MANAGERS_SHARE: 403,
  ACCESS_TWICE: 400,
  ACCESS_GONE: 404,
  ACCESS_EXISTS: 409,
  ACCESS_BUSY: 409,
  RECIPIENT_GONE: 404,
  ENTRY_GONE: 404,
  CANNOT_MANAGE: 400,
  HAS_MANAGER: 409,
  OWN_ACCESS: 409,
  NOT_ABANDONED: 409,
  NAME_TAKEN: 409,
  NO_CURSOR: 400,
  NOT_A_FOLDER: 409,
  NOT_A_FILE: 409,
  TOP_FOLDER: 409,
  INTO_ITSELF: 409,
  TOO_MANY_LEVELS: 409,
  TOO_MANY_TO_COPY: 409,
  TOO_MANY_TO_MOVE: 409,
  VERSION_CONFLICT: 409,
  TOO_LARGE: 413,
  INCOMPLETE: 400,
  EXPIRED: 409,
  STORE_UNAVAILABLE: 503,
  CONTENT_UNAVAILABLE: 503,
  BUSY: 409,
};

type Values<C extends Code> = Messages[C] extends (values: infer V) => string ? [values: V] : [];

export const refuse = <C extends Code>(locale: string, code: C, ...values: Values<C>): Result<never> => {
  const message: unknown = refusalMessages.resolve([locale]).t[code];
  return fail({ code, message: String(typeof message === "function" ? message(values[0]) : message), status: statuses[code] });
};
