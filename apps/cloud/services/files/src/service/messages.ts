import { fail, i18n, type Result, type ServiceError } from "@k2b/stdlib";

const megabytes = (bytes: number) => Math.floor(bytes / 1024 ** 2);

/** Why something about files and folders was refused, in the language of the request. The codes are for programs. */
export const refusalMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      NOT_FOUND: "This file or folder does not exist, or you have no access to it.",
      FORBIDDEN: "Changing files and folders in this storage is not possible, because you may only read there.",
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
      ONLY_MANAGERS_SHARE:
        "Sharing is not possible, because this credential may not manage storages. Create the storage without sharing it.",
      ACCESS_TWICE:
        "Every person, group and service account can be in the list once, and you are in it already. Remove what is there twice.",
      ACCESS_GONE: "Somebody in the list has no account any more, or the group is gone. Remove the entry and try again.",
      NAME_TAKEN: "A file or folder with this name already exists in this folder. Use another name.",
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
      ONLY_MANAGERS_SHARE:
        "Teilen ist nicht möglich, weil dieser Zugangsschlüssel keine Ablagen verwalten darf. Lege die Ablage an, ohne sie zu teilen.",
      ACCESS_TWICE:
        "Jede Person, jede Gruppe und jedes Dienstkonto steht nur einmal in der Liste, und du stehst schon darin. Entferne, was doppelt ist.",
      ACCESS_GONE:
        "Jemand aus der Liste hat kein Konto mehr, oder die Gruppe gibt es nicht mehr. Entferne den Eintrag und versuche es noch einmal.",
      NAME_TAKEN: "In diesem Ordner gibt es schon eine Datei oder einen Ordner mit diesem Namen. Verwende einen anderen Namen.",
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
  ONLY_MANAGERS_SHARE: 403,
  ACCESS_TWICE: 400,
  ACCESS_GONE: 404,
  NAME_TAKEN: 409,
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
