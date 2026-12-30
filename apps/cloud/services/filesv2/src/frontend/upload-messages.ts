import { i18n } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { type UploadLimit, UploadTransferError, uploadLimit } from "../upload-transfer";
import type { UploadAnnouncement, UploadStatus, UploadWait } from "./upload-batch";

const enFiles = (n: number) => (n === 1 ? "1 file" : `${n} files`);
const deFiles = (n: number) => (n === 1 ? "1 Datei" : `${n} Dateien`);
const enAllExist = (n: number) => (n === 1 ? "The file already exists" : `All ${n} files already exist`);
const deAllExist = (n: number) => (n === 1 ? "Die Datei existiert bereits" : `Alle ${n} Dateien existieren bereits`);

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      name: "Upload",
      percent: (value: number) => `${value}%`,
      uploadingTo: (target: string) => `Uploading to “${target}”`,
      uploading: "Uploading",
      finishing: "Finishing…",
      finishingStatus: "Finishing",
      transferred: ({ sent, size }: { sent: string; size: string }) => `${sent} of ${size}`,
      uploadedTo: (target: string) => `Uploaded to “${target}”`,
      uploaded: "Upload complete",
      nothingUploaded: "Nothing uploaded",
      allExist: enAllExist,
      failedTitle: (n: number) => `${enFiles(n)} failed`,
      cancelled: "Upload cancelled",
      count: ({ done, count }: { done: number; count: number }) => `${done} of ${enFiles(count)}`,
      remainingTime: (seconds: number) =>
        seconds < 60 ? "less than 1 min" : seconds < 3600 ? `about ${Math.ceil(seconds / 60)} min` : `about ${Math.ceil(seconds / 3600)} h`,
      errors: (n: number) => (n === 1 ? "1 error" : `${n} errors`),
      valueText: ({ percent, done, count }: { percent: number; done: number; count: number }) =>
        `${percent}%, ${done} of ${enFiles(count)} uploaded`,
      bar: "Total upload progress",
      list: "Files in this upload",
      showList: "Show file list",
      hideList: "Hide file list",
      cancelAll: "Cancel all",
      cancelUpload: "Cancel upload",
      view: "View",
      viewFolder: (target: string) => `View “${target}”`,
      retry: "Try again",
      retryAll: (n: number) => `Upload ${enFiles(n)} again`,
      retryFile: (name: string) => `Try again: ${name}`,
      retryHint: "Try again uploads the file as it was chosen.",
      leave: "Leaving stops the upload. Leave this page?",
      status: (status: UploadStatus) =>
        ({
          pending: "Waiting",
          working: "Uploading",
          success: "Uploaded",
          failed: "Failed",
          skipped: "Skipped, already exists",
          cancelled: "Cancelled",
        })[status],
      failed: "Could not be uploaded",
      // A row shows one line, so the first sentence is the cause and fits a phone; the hint of "Try again" has the rest.
      // "Try again" sends the file under the name it was chosen with, so only a new name in Files makes it work.
      folderThere: "A folder here has this name. Rename it and try again, or choose the file again under another name.",
      fileThere: (folder: string) =>
        `A file here has the folder's name. Rename the file “${folder}” and try again, or choose the folder again under another name.`,
      notFoldersTitle: (n: number) => `${n === 1 ? "Folder" : "Folders"} not created`,
      notFolders: (names: readonly string[]) =>
        names.length === 1
          ? `“${names[0]}” is a file here. Rename the file or the folder, then add the folder again.`
          : `These names belong to files here: ${names.map((name) => `“${name}”`).join(", ")}. Rename the files or the folders, then add the folders again.`,
      offline: "No connection",
      stalled: "No response from the file server",
      serverStalled: "No response from the server",
      busy: "The file server is busy",
      rateLimited: "Too many uploads in a short time",
      // Which limit, and that nothing is lost, in the one line of a row on a phone. Beside it stands Try again.
      limitReached: (limit: UploadLimit) =>
        ({
          upload_requests: "Sent too often. Parts are kept",
          upload_memory: "Too many uploads. Parts are kept",
        })[limit],
      waitingForNetwork: "Waiting for network",
      wait: (wait: UploadWait) =>
        ({
          network: "Waiting for network",
          stalled: "No response, trying again soon",
          busy: "File server busy, trying again soon",
          rate_limited: "Short pause after many uploads",
          upload_requests: "Sent too often. Parts are kept, goes on in 1 min",
          upload_memory: "Many uploads now. Parts are kept, goes on soon",
          retrying: "Trying again",
        })[wait],
      announce: (said: UploadAnnouncement | { kind: "failures"; count: number }): string => {
        switch (said.kind) {
          case "started":
            return `Upload started: ${enFiles(said.count)}.`;
          case "appended":
            return `${enFiles(said.added)} added. Now ${enFiles(said.count)} in the upload.`;
          case "progress":
            return `${said.percent}% uploaded, ${said.done} of ${enFiles(said.count)}.`;
          case "failed":
            return `${said.name} could not be uploaded: ${said.reason.replace(/\.$/, "")}.`;
          case "failures":
            return `${enFiles(said.count)} could not be uploaded.`;
          case "retrying":
            return said.count === 1 ? `Uploading ${said.name} again.` : `Uploading ${enFiles(said.count)} again.`;
          case "offline":
            return "Waiting for network. The upload continues by itself when the connection is back.";
          case "online":
            return "Connection is back. The upload continues.";
          case "finished":
            if (said.failed) return `Upload finished. ${said.done} of ${enFiles(said.count)} uploaded, ${said.failed} failed.`;
            return !said.count && said.skipped
              ? `Nothing uploaded. ${enAllExist(said.skipped)}.`
              : `Upload complete. ${enFiles(said.done)} uploaded${said.skipped ? `, ${said.skipped} skipped because they already exist` : ""}.`;
          case "cancelled":
            return `Upload cancelled. ${said.done} of ${enFiles(said.count)} uploaded.`;
        }
      },
    },
    de: {
      percent: (value: number) => `${value} %`,
      name: "Upload",
      uploadingTo: (target: string) => `Hochladen nach „${target}“`,
      uploading: "Hochladen",
      finishing: "Wird abgeschlossen…",
      finishingStatus: "Wird abgeschlossen",
      transferred: ({ sent, size }: { sent: string; size: string }) => `${sent} von ${size}`,
      uploadedTo: (target: string) => `In „${target}“ hochgeladen`,
      uploaded: "Upload abgeschlossen",
      nothingUploaded: "Nichts hochgeladen",
      allExist: deAllExist,
      failedTitle: (n: number) => `${deFiles(n)} fehlgeschlagen`,
      cancelled: "Upload abgebrochen",
      count: ({ done, count }: { done: number; count: number }) => `${done} von ${deFiles(count)}`,
      remainingTime: (seconds: number) =>
        seconds < 60 ? "unter 1 Min." : seconds < 3600 ? `ca. ${Math.ceil(seconds / 60)} Min.` : `ca. ${Math.ceil(seconds / 3600)} Std.`,
      errors: (n: number) => `${n} Fehler`,
      valueText: ({ percent, done, count }: { percent: number; done: number; count: number }) =>
        `${percent} %, ${done} von ${deFiles(count)} hochgeladen`,
      bar: "Fortschritt des gesamten Uploads",
      list: "Dateien in diesem Upload",
      showList: "Dateiliste anzeigen",
      hideList: "Dateiliste ausblenden",
      cancelAll: "Alle abbrechen",
      cancelUpload: "Upload abbrechen",
      view: "Ansehen",
      viewFolder: (target: string) => `„${target}“ ansehen`,
      retry: "Erneut versuchen",
      retryAll: (n: number) => `${deFiles(n)} erneut hochladen`,
      retryFile: (name: string) => `Erneut versuchen: ${name}`,
      retryHint: "Erneut versuchen lädt die Datei so hoch, wie sie ausgewählt wurde.",
      leave: "Beim Verlassen wird der Upload abgebrochen. Seite verlassen?",
      status: (status: UploadStatus) =>
        ({
          pending: "Wartet",
          working: "Wird hochgeladen",
          success: "Hochgeladen",
          failed: "Fehlgeschlagen",
          skipped: "Übersprungen, existiert bereits",
          cancelled: "Abgebrochen",
        })[status],
      failed: "Konnte nicht hochgeladen werden",
      folderThere:
        "Hier heißt schon ein Ordner so. Benenne ihn um und versuch es erneut, oder wähl die Datei unter einem anderen Namen neu aus.",
      fileThere: (folder: string) =>
        `Hier heißt eine Datei wie der Ordner. Benenne die Datei „${folder}“ um und versuch es erneut, oder wähl den Ordner unter einem anderen Namen neu aus.`,
      notFoldersTitle: () => "Ordner nicht erstellt",
      notFolders: (names: readonly string[]) =>
        names.length === 1
          ? `„${names[0]}“ ist hier eine Datei. Benenne die Datei oder den Ordner um und füg den Ordner dann noch einmal hinzu.`
          : `So heißen hier schon Dateien: ${names.map((name) => `„${name}“`).join(", ")}. Benenne die Dateien oder die Ordner um und füg die Ordner dann noch einmal hinzu.`,
      offline: "Keine Verbindung",
      stalled: "Keine Antwort vom Dateiserver",
      serverStalled: "Keine Antwort vom Server",
      busy: "Der Dateiserver ist ausgelastet",
      rateLimited: "Zu viele Uploads in kurzer Zeit",
      limitReached: (limit: UploadLimit) =>
        ({
          upload_requests: "Zu oft gesendet. Teile bleiben erhalten",
          upload_memory: "Zu viele Uploads. Teile bleiben erhalten",
        })[limit],
      waitingForNetwork: "Wartet auf Netzwerk",
      wait: (wait: UploadWait) =>
        ({
          network: "Wartet auf Netzwerk",
          stalled: "Keine Antwort, gleich neuer Versuch",
          busy: "Dateiserver ausgelastet, gleich neuer Versuch",
          rate_limited: "Kurze Pause nach vielen Uploads",
          upload_requests: "Zu oft gesendet. Teile bleiben, weiter in 1 Min.",
          upload_memory: "Viele Uploads. Teile bleiben, gleich geht es weiter",
          retrying: "Neuer Versuch",
        })[wait],
      announce: (said: UploadAnnouncement | { kind: "failures"; count: number }): string => {
        switch (said.kind) {
          case "started":
            return `Upload gestartet: ${deFiles(said.count)}.`;
          case "appended":
            return `${deFiles(said.added)} hinzugefügt. Jetzt ${deFiles(said.count)} im Upload.`;
          case "progress":
            return `${said.percent} % hochgeladen, ${said.done} von ${deFiles(said.count)}.`;
          case "failed":
            return `${said.name} konnte nicht hochgeladen werden: ${said.reason.replace(/\.$/, "")}.`;
          case "failures":
            return `${deFiles(said.count)} konnten nicht hochgeladen werden.`;
          case "retrying":
            return said.count === 1 ? `${said.name} wird erneut hochgeladen.` : `${deFiles(said.count)} werden erneut hochgeladen.`;
          case "offline":
            return "Wartet auf Netzwerk. Der Upload geht von selbst weiter, sobald die Verbindung zurück ist.";
          case "online":
            return "Die Verbindung ist zurück. Der Upload geht weiter.";
          case "finished":
            if (said.failed) return `Upload beendet. ${said.done} von ${deFiles(said.count)} hochgeladen, ${said.failed} fehlgeschlagen.`;
            return !said.count && said.skipped
              ? `Nichts hochgeladen. ${deAllExist(said.skipped)}.`
              : `Upload abgeschlossen. ${deFiles(said.done)} hochgeladen${said.skipped ? `, ${said.skipped} übersprungen, weil sie bereits existieren` : ""}.`;
          case "cancelled":
            return `Upload abgebrochen. ${said.done} von ${deFiles(said.count)} hochgeladen.`;
        }
      },
    },
  },
});

export type UploadMessages = ReturnType<typeof messages.resolve>["t"];

export function uploadFailureReason(error: unknown, t: UploadMessages): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return t.offline;
  const limit = uploadLimit(error);
  if (limit) return t.limitReached(limit);
  if (error instanceof UploadTransferError) {
    if (error.kind === "stalled") return error.origin === "cloud" ? t.serverStalled : t.stalled;
    if (error.kind === "rate_limited") return t.rateLimited;
    if (error.kind === "busy") return t.busy;
    if (error.kind === "network") return t.offline;
    return error.message || t.failed;
  }
  if (error instanceof DOMException && error.name === "TimeoutError") return t.serverStalled;
  return error instanceof Error && error.message && error.message !== "path_conflict" ? error.message : t.failed;
}

export const useUploadMessages = () => {
  const locale = useLocale();
  return () => messages.resolve([locale()]).t;
};
