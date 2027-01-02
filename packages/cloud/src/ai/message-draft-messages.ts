import { i18n } from "@k2b/stdlib";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      only_in_person: "The text in the input belongs to the person who writes it. Programs and agents cannot read or change it.",
      not_found: "This chat does not exist any more.",
      read_only: "You can read this chat, but no longer write in it.",
      chatOnlyInPerson: "Only you can write in this chat. Open it in the browser.",
      conflict: "The text in the input changed on another device.",
      programOutdated:
        "Nothing was saved or sent. Programs no longer write into the input of a chat. If this is `cld`, it is too old for this Cloud: run `cld plugins update assistant`, then send the message again. Any other program sends its text with `content` and `key` to `POST /api/ai/conversations/{id}/turns`.",
      pageOutdated: "The message still waits. This page is from before an update of Cloud: load it again, then edit the message.",
      keyReused: "Not sent: this key already stands for another message. Choose a new one for each message.",
      queuePersonOnly:
        "Not sent: the assistant is busy in this chat or other messages wait, and a program with an API key cannot join this queue. Try again later.",
      queuedMessageOfOthers:
        "Only the person who wrote this message can change it or send it now. They can also remove it, and so can whoever manages the agent.",
      draftEmpty: "There is no text to send.",
      filesMissing: ({ names }: { names: string }) =>
        `Not saved or sent: ${names} is no longer there. Remove it from your message or attach it again.`,
      fileChanged: ({ path }: { path: string }) => `The file “${path}” was changed or deleted in the meantime.`,
      fileMissing: "This file is no longer there.",
      fileInUse: "The text in the input still names this file. Remove it there first.",
      recordingOnlyInPerson: "A recording belongs to the person who spoke. Programs and agents cannot read or change it.",
      recordingMissing: "This recording is no longer there.",
      fileTooLarge: ({ megabytes }: { megabytes: number }) => `This file is too large. A file can take up ${megabytes} MB.`,
      storageFull: ({ megabytes }: { megabytes: number }) =>
        `Not enough space in this chat. Its files can take up ${megabytes} MB together. Recordings and files that are not sent yet count too.`,
    },
    de: {
      only_in_person:
        "Der Text im Eingabefeld gehört der Person, die ihn schreibt. Programme und Agenten können ihn weder lesen noch ändern.",
      not_found: "Diesen Chat gibt es nicht mehr.",
      read_only: "Du kannst diesen Chat lesen, aber nicht mehr darin schreiben.",
      chatOnlyInPerson: "Nur du selbst kannst in diesem Chat schreiben. Öffne ihn im Browser.",
      conflict: "Der Text im Eingabefeld wurde auf einem anderen Gerät geändert.",
      programOutdated:
        "Es wurde nichts gespeichert oder gesendet. Programme schreiben nicht mehr in das Eingabefeld eines Chats. Falls dies `cld` ist, ist es für diese Cloud zu alt: `cld plugins update assistant` ausführen und die Nachricht erneut senden. Jedes andere Programm sendet seinen Text mit `content` und `key` an `POST /api/ai/conversations/{id}/turns`.",
      pageOutdated:
        "Die Nachricht wartet noch. Diese Seite ist von vor einem Update von Cloud: Lade sie neu und bearbeite dann die Nachricht.",
      keyReused: "Nicht gesendet: Dieser Schlüssel steht schon für eine andere Nachricht. Wähle für jede Nachricht einen neuen.",
      queuePersonOnly:
        "Nicht gesendet: Der Assistent arbeitet in diesem Chat gerade oder andere Nachrichten warten, und ein Programm mit einem API-Schlüssel kann sich hier nicht anstellen. Versuche es später erneut.",
      queuedMessageOfOthers:
        "Nur wer diese Nachricht geschrieben hat, kann sie ändern oder jetzt senden. Entfernen kann sie auch, wer den Agenten verwaltet.",
      draftEmpty: "Es gibt keinen Text zum Senden.",
      filesMissing: ({ names }: { names: string }) =>
        `Nicht gespeichert oder gesendet: ${names} ist nicht mehr da. Entferne die Datei aus deiner Nachricht oder hänge sie neu an.`,
      fileChanged: ({ path }) => `Die Datei „${path}“ wurde inzwischen geändert oder gelöscht.`,
      fileMissing: "Diese Datei ist nicht mehr da.",
      fileInUse: "Der Text im Eingabefeld nennt diese Datei noch. Entferne sie zuerst dort.",
      recordingOnlyInPerson:
        "Eine Aufnahme gehört der Person, die gesprochen hat. Programme und Agenten können sie weder lesen noch ändern.",
      recordingMissing: "Diese Aufnahme ist nicht mehr da.",
      fileTooLarge: ({ megabytes }) => `Diese Datei ist zu groß. Eine Datei darf ${megabytes} MB groß sein.`,
      storageFull: ({ megabytes }) =>
        `In diesem Chat ist nicht genug Platz. Zusammen dürfen seine Dateien ${megabytes} MB groß sein. Auch Aufnahmen und nicht gesendete Dateien zählen mit.`,
    },
  },
});

export const messageDraftMessages = (locale: string) => messages.resolve([locale]).t;
