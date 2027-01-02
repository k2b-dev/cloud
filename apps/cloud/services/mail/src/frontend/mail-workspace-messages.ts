import { i18n } from "@k2b/stdlib";
import type { MailActionId } from "./_components/mail-actions";

export const mailWorkspaceMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      livePaused: "Live updates paused",
      liveInterrupted: "Reload to see the latest messages.",
      reload: "Reload",
      selectConversationActivity: "Select a conversation to load its activity",
      refreshActivityFailed: "Conversation activity could not be refreshed",
      loadViewFailed: "Could not load mailbox view",
      openViewFailed: "Could not open this mailbox view.",
      closeConversationFailed: "Could not close this conversation.",
      changeListViewFailed: "Could not change the list view.",
      settingsRefreshFailed: "Mailbox settings were saved, but this view could not be refreshed yet.",
      healthRefreshFailed: "Mailbox health changed, but this view could not be refreshed yet.",
      connectionChecksFailed: "The incoming or outgoing mail check failed. Details are available in the connection settings.",
      restoreViewFailed: "Could not restore this mailbox view.",
      openConversationFailed: "Could not open this conversation.",
      mailboxNotRefreshed: "Mailbox not refreshed",
      refreshMailboxFailed: "Could not refresh this mailbox yet. Reload to confirm the latest state.",
      refreshMailboxFailedTitle: "Not refreshed",
      moveToFolder: "Move to folder",
      searchFolders: "Search folders...",
      noFolder: "No selectable folder found.",
      providerFolder: "Provider folder",
      chooseConversation: "Choose conversation",
      searchConversation: "Search by sender or subject...",
      chooseRecentConversation: "Choose a recent conversation or search this mailbox.",
      noOtherConversation: "No other conversation found.",
      searchConversationsFailed: "Could not search conversations",
      unknownSender: "Unknown sender",
      noSubject: "(no subject)",
      thisConversation: "this conversation",
      selectedConversation: "the selected conversation",
      mergeQuestion: ({ source, target }: { source: string; target: string }) =>
        `Move every message, comment, draft, tag, and reference from “${source}” into “${target}”? The target keeps its work state, and the assignees of both stay assigned. There is no automatic undo.`,
      mergeTitle: "Merge conversations?",
      merge: "Merge conversations",
      mergeFailed: "Could not merge conversations",
      mergedOpenFailed: "The merged conversation could not be opened yet. Reload to confirm the latest state.",
      merged: "Conversations merged",
      mergedRefreshFailed: "Conversations merged, refresh failed",
      conversationUnchanged: "Conversation was not changed",
      onlyMessage: "This is the only message in the conversation. Merge the whole conversation instead.",
      messageCannotMove: "Message cannot be moved on its own",
      moveMessageQuestion: ({ target }: { target: string }) => `Move this message and its linked internal comments into “${target}”?`,
      moveMessageTitle: "Move message?",
      moveMessage: "Move message",
      moveMessageFailed: "Could not move message",
      messageMoved: "Message moved to another conversation",
      messageMovedRefreshFailed: "Message moved, refresh failed",
      messageNotMoved: "Message was not moved",
      splitQuestion:
        "Create a separate conversation from this message and its linked internal comments? Drafts stay in the original conversation, and the new conversation keeps its assignees. There is no automatic undo.",
      splitTitle: "Start a new conversation?",
      createConversation: "Create conversation",
      splitFailed: "Could not create a separate conversation",
      splitOpenFailed: "The new conversation could not be opened yet. Reload to confirm the latest state.",
      splitCreated: "New conversation created",
      splitRefreshFailed: "Conversation created, refresh failed",
      chooseFolderFirstBody: "Open the conversation from a mailbox folder, then try this action again.",
      chooseFolderFirst: "Choose a folder first",
      nothingToMoveBody: "The selected conversations are already in this folder",
      nothingToMove: "Nothing to move",
      updateConversationsFailed: "Could not update conversations",
      addTagsFailed: "Could not add tags",
      tagsAlreadyPresent: "Selected conversations already had these tags",
      tagsAdded: ({ count }: { count: number }) => `Tags added to ${count} ${count === 1 ? "conversation" : "conversations"}`,
      tagsRefreshFailed: "Tags added, refresh failed",
      updateTagsFailed: "Could not update tags",
      tagsUpdated: "Tags updated",
      assignConversations: "Assign conversations",
      assignToMe: "Assign to me",
      removeMe: "Remove me",
      unassign: "Remove all assignees",
      searchPeople: "Search people and accounts...",
      noMatchingPeople: "No matching person or account that can be assigned.",
      assignFailed: "Could not assign the conversations",
      assignedTo: ({ count, name }: { count: number; name: string }) =>
        `${count} ${count === 1 ? "conversation" : "conversations"} assigned to ${name}`,
      assignedToYou: ({ count }: { count: number }) => `${count} ${count === 1 ? "conversation" : "conversations"} assigned to you`,
      removedYou: ({ count }: { count: number }) => `You were removed from ${count} ${count === 1 ? "conversation" : "conversations"}`,
      removedFrom: ({ count, name }: { count: number; name: string }) =>
        `${name} removed from ${count} ${count === 1 ? "conversation" : "conversations"}`,
      unassignedCount: ({ count }: { count: number }) =>
        `Removed all assignees from ${count} ${count === 1 ? "conversation" : "conversations"}`,
      undo: "Undo",
      assignmentUndone: ({ count }: { count: number }) =>
        `Assignment undone for ${count} ${count === 1 ? "conversation" : "conversations"}`,
      notAssignedTitle: ({ failed, total }: { failed: number; total: number }) => `${failed} of ${total} conversations were not changed`,
      notAssignedBody: "They no longer belong to this mailbox. Refresh the list to see the current conversations.",
      assignRefreshFailed: "Assignment saved, refresh failed",
      conversationChanged: "Conversation changed",
      conversation: "Conversation",
      conversationList: "Conversation list",
      resizeList: "Resize conversation list",
      listWidthSaveFailed: "The list width could not be saved. It applies until you reload.",
      selectAllConversations: "Select all shown conversations",
      clearSelection: "Clear selection",
      loadingDetails: "Loading conversation details",
      detailsUnavailable: "Conversation details are unavailable",
      refreshConversation: "Try refreshing this conversation.",
      actionFailed: "Could not update the conversation",
      actionMoved: ({
        actionId,
        count,
        messages,
        folder,
      }: {
        actionId: MailActionId;
        count: number;
        messages: boolean;
        folder: string;
      }) => {
        const noun = messages ? (count === 1 ? "Message" : `${count} messages`) : count === 1 ? "Conversation" : `${count} conversations`;
        if (actionId === "archive") return `${noun} archived`;
        const destination = actionId === "trash" ? "Trash" : actionId === "junk" ? "Junk" : actionId === "not_spam" ? "Inbox" : folder;
        return `${noun} moved${destination ? ` to ${destination}` : ""}`;
      },
      actionAnnouncement: ({ actionId, count, messages }: { actionId: MailActionId; count: number; messages: boolean }) => {
        const text =
          actionId === "mark_read"
            ? "Marked as read"
            : actionId === "mark_unread"
              ? "Marked as unread"
              : actionId === "flag"
                ? "Flagged"
                : "Flag removed";
        if (count === 1) return text;
        const noun = messages ? "messages" : "conversations";
        return actionId === "unflag" ? `Flag removed from ${count} ${noun}` : `${count} ${noun} ${text.toLowerCase()}`;
      },
      undone: "Undone",
      undoFailed: "Could not undo",
      undoNotMoved: ({ label, folder }: { label: string; folder: string | null }) =>
        `${label}: The mail server did not move it back. ${folder ? `It is still in ${folder}.` : "It was not moved back."}`,
      somePlacementsQueued: "some placements were already queued",
      noProviderPlacement: "No active provider folder is available for this conversation.",
      actionCouldNotBeQueued: "The action could not be queued.",
      chooseDestinationBeforeMoving: "Choose a destination folder before moving conversations.",
      conversationsFailed: ({ failed, total }: { failed: number; total: number }) => `${failed} of ${total} conversations failed`,
      changeNotApplied: "The change did not reach the mail server",
      changesNotApplied: ({ failed, total }: { failed: number; total: number }) =>
        `${failed} of ${total} conversations were not changed on the mail server`,
      moreNotApplied: ({ count }: { count: number }) => `and ${count} more`,
      failureMessageGone: "The message was moved or deleted in another mail app.",
      failureMessageChanged: "The message changed in another mail app.",
      failureNotAllowed: "The mail account no longer allows this change.",
      failureAccessRevoked: "The access to this mailbox no longer allows this change. Ask somebody who manages the mailbox.",
      failureSignInEnded:
        "The sign-in of the program that ordered this change has ended. Repeat the change here, or sign the program in again.",
      failureAccountBlocked: "The service account behind this change may not sign in now. Ask an administrator.",
      failureFolderUnavailable: "The folder is no longer available.",
      failureCancelled: "The change was cancelled.",
      failureKept: "The conversation is kept, so Cloud does not delete it or move it to Trash, Junk, or Drafts.",
      failureKeptCopyOnly: "Only Cloud's kept copy is left, so the mail server can't change it.",
      failureUnclear: "It is unclear whether the mail server made the change. Check the conversation.",
      failureNotApplied: "The mail server did not make the change.",
      tryAgain: "Try again",
      countsUnavailableTitle: "Counts missing",
      countsUnavailable: "The numbers of the views are not available right now.",
      mailboxDetailsFailed: "Could not load the mailbox details",
      // Compose from the mailbox uses the compose page's copy (mail-composer-messages), word for word.
      preparingMessage: "Preparing message...",
      draftCreateFailed: "Could not create draft",
      localMessageFailed: "The browser could not keep this message locally. Free some site storage and try again.",
      startMessageFailed: "Could not start message",
    },
    de: {
      livePaused: "Live-Aktualisierungen pausiert",
      liveInterrupted: "Lade die Seite neu, um die neuesten Nachrichten zu sehen.",
      reload: "Neu laden",
      selectConversationActivity: "Wähle eine Unterhaltung aus, um ihre Aktivitäten zu laden",
      refreshActivityFailed: "Die Aktivitäten der Unterhaltung konnten nicht aktualisiert werden",
      loadViewFailed: "Die Postfachansicht konnte nicht geladen werden",
      openViewFailed: "Die Postfachansicht konnte nicht geöffnet werden.",
      closeConversationFailed: "Die Unterhaltung konnte nicht geschlossen werden.",
      changeListViewFailed: "Die Listenansicht konnte nicht geändert werden.",
      settingsRefreshFailed: "Die Postfacheinstellungen wurden gespeichert, aber die Ansicht konnte noch nicht aktualisiert werden.",
      healthRefreshFailed: "Der Postfachstatus wurde geändert, aber die Ansicht konnte noch nicht aktualisiert werden.",
      connectionChecksFailed:
        "Die Prüfung des E-Mail-Empfangs oder -Versands ist fehlgeschlagen. Details findest du in den Verbindungseinstellungen.",
      restoreViewFailed: "Die Postfachansicht konnte nicht wiederhergestellt werden.",
      openConversationFailed: "Die Unterhaltung konnte nicht geöffnet werden.",
      mailboxNotRefreshed: "Postfach nicht aktualisiert",
      refreshMailboxFailed: "Das Postfach konnte noch nicht aktualisiert werden. Lade die Seite neu, um den aktuellen Stand zu prüfen.",
      refreshMailboxFailedTitle: "Nicht aktualisiert",
      moveToFolder: "In Ordner verschieben",
      searchFolders: "Ordner durchsuchen...",
      noFolder: "Kein geeigneter Ordner gefunden.",
      providerFolder: "Ordner des Anbieters",
      chooseConversation: "Unterhaltung auswählen",
      searchConversation: "Nach Absender oder Betreff suchen...",
      chooseRecentConversation: "Wähle eine kürzlich verwendete Unterhaltung aus oder durchsuche dieses Postfach.",
      noOtherConversation: "Keine weitere Unterhaltung gefunden.",
      searchConversationsFailed: "Unterhaltungen konnten nicht durchsucht werden",
      unknownSender: "Unbekannter Absender",
      noSubject: "(Kein Betreff)",
      thisConversation: "diese Unterhaltung",
      selectedConversation: "die ausgewählte Unterhaltung",
      mergeQuestion: ({ source, target }) =>
        `Alle Nachrichten, Kommentare, Entwürfe, Tags und Verweise aus „${source}“ nach „${target}“ verschieben? Der Bearbeitungsstand der Zielunterhaltung bleibt erhalten, und die zugewiesenen Personen beider Unterhaltungen bleiben zugewiesen. Es gibt kein automatisches Rückgängigmachen.`,
      mergeTitle: "Unterhaltungen zusammenführen?",
      merge: "Unterhaltungen zusammenführen",
      mergeFailed: "Unterhaltungen konnten nicht zusammengeführt werden",
      mergedOpenFailed:
        "Die zusammengeführte Unterhaltung konnte noch nicht geöffnet werden. Lade die Seite neu, um den aktuellen Stand zu prüfen.",
      merged: "Unterhaltungen zusammengeführt",
      mergedRefreshFailed: "Unterhaltungen zusammengeführt, Aktualisierung fehlgeschlagen",
      conversationUnchanged: "Die Unterhaltung wurde nicht geändert",
      onlyMessage: "Dies ist die einzige Nachricht der Unterhaltung. Führe stattdessen die gesamte Unterhaltung zusammen.",
      messageCannotMove: "Die Nachricht kann nicht einzeln verschoben werden",
      moveMessageQuestion: ({ target }) => `Diese Nachricht und ihre verknüpften internen Kommentare nach „${target}“ verschieben?`,
      moveMessageTitle: "Nachricht verschieben?",
      moveMessage: "Nachricht verschieben",
      moveMessageFailed: "Die Nachricht konnte nicht verschoben werden",
      messageMoved: "Nachricht in eine andere Unterhaltung verschoben",
      messageMovedRefreshFailed: "Nachricht verschoben, Aktualisierung fehlgeschlagen",
      messageNotMoved: "Die Nachricht wurde nicht verschoben",
      splitQuestion:
        "Aus dieser Nachricht und ihren verknüpften internen Kommentaren eine eigene Unterhaltung erstellen? Entwürfe bleiben in der ursprünglichen Unterhaltung, und die neue Unterhaltung behält ihre zugewiesenen Personen. Es gibt kein automatisches Rückgängigmachen.",
      splitTitle: "Neue Unterhaltung erstellen?",
      createConversation: "Unterhaltung erstellen",
      splitFailed: "Es konnte keine eigene Unterhaltung erstellt werden",
      splitOpenFailed: "Die neue Unterhaltung konnte noch nicht geöffnet werden. Lade die Seite neu, um den aktuellen Stand zu prüfen.",
      splitCreated: "Neue Unterhaltung erstellt",
      splitRefreshFailed: "Unterhaltung erstellt, Aktualisierung fehlgeschlagen",
      chooseFolderFirstBody: "Öffne die Unterhaltung aus einem Postfachordner und versuche es erneut.",
      chooseFolderFirst: "Zuerst Ordner auswählen",
      nothingToMoveBody: "Die ausgewählten Unterhaltungen befinden sich bereits in diesem Ordner",
      nothingToMove: "Nichts zu verschieben",
      updateConversationsFailed: "Die Unterhaltungen konnten nicht aktualisiert werden",
      addTagsFailed: "Tags konnten nicht hinzugefügt werden",
      tagsAlreadyPresent: "Die ausgewählten Unterhaltungen haben diese Tags bereits",
      tagsAdded: ({ count }) => `Tags zu ${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} hinzugefügt`,
      tagsRefreshFailed: "Tags hinzugefügt, Aktualisierung fehlgeschlagen",
      updateTagsFailed: "Tags konnten nicht aktualisiert werden",
      tagsUpdated: "Tags aktualisiert",
      assignConversations: "Unterhaltungen zuweisen",
      assignToMe: "Mir zuweisen",
      removeMe: "Mich entfernen",
      unassign: "Alle Zuweisungen entfernen",
      searchPeople: "Personen und Konten suchen...",
      noMatchingPeople: "Keine passende Person und kein passendes Konto für die Zuweisung.",
      assignFailed: "Die Unterhaltungen konnten nicht zugewiesen werden",
      assignedTo: ({ count, name }) => `${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} an ${name} zugewiesen`,
      assignedToYou: ({ count }) => `${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} dir zugewiesen`,
      removedYou: ({ count }) => `Du wurdest aus ${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} entfernt`,
      removedFrom: ({ count, name }) => `${name} aus ${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} entfernt`,
      unassignedCount: ({ count }) => `Alle Zuweisungen von ${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} entfernt`,
      undo: "Rückgängig",
      assignmentUndone: ({ count }) => `Zuweisung von ${count} ${count === 1 ? "Unterhaltung" : "Unterhaltungen"} rückgängig gemacht`,
      notAssignedTitle: ({ failed, total }) => `${failed} von ${total} Unterhaltungen wurden nicht geändert`,
      notAssignedBody: "Sie gehören nicht mehr zu diesem Postfach. Aktualisiere die Liste, um den aktuellen Stand zu sehen.",
      assignRefreshFailed: "Zuweisung gespeichert, Aktualisierung fehlgeschlagen",
      conversationChanged: "Die Unterhaltung wurde geändert",
      conversation: "Unterhaltung",
      conversationList: "Unterhaltungsliste",
      resizeList: "Breite der Unterhaltungsliste ändern",
      listWidthSaveFailed: "Die Breite der Liste ließ sich nicht speichern. Sie gilt bis zum Neuladen.",
      selectAllConversations: "Alle angezeigten Unterhaltungen auswählen",
      clearSelection: "Auswahl aufheben",
      loadingDetails: "Unterhaltungsdetails werden geladen",
      detailsUnavailable: "Unterhaltungsdetails sind nicht verfügbar",
      refreshConversation: "Aktualisiere die Unterhaltung und versuche es erneut.",
      actionFailed: "Die Unterhaltung konnte nicht aktualisiert werden",
      actionMoved: ({ actionId, count, messages, folder }) => {
        const noun = messages
          ? count === 1
            ? "Nachricht"
            : `${count} Nachrichten`
          : count === 1
            ? "Unterhaltung"
            : `${count} Unterhaltungen`;
        if (actionId === "archive") return `${noun} archiviert`;
        const destination =
          actionId === "trash"
            ? "in den Papierkorb"
            : actionId === "junk"
              ? "in Spam"
              : actionId === "not_spam"
                ? "in den Posteingang"
                : folder
                  ? `nach ${folder}`
                  : "";
        return `${noun}${destination ? ` ${destination}` : ""} verschoben`;
      },
      actionAnnouncement: ({ actionId, count, messages }) => {
        const text =
          actionId === "mark_read"
            ? "Als gelesen markiert"
            : actionId === "mark_unread"
              ? "Als ungelesen markiert"
              : actionId === "flag"
                ? "Markiert"
                : "Markierung entfernt";
        if (count === 1) return text;
        const noun = messages ? "Nachrichten" : "Unterhaltungen";
        return actionId === "unflag" ? `Markierung von ${count} ${noun} entfernt` : `${count} ${noun} ${text.toLowerCase()}`;
      },
      undone: "Rückgängig gemacht",
      undoFailed: "Rückgängig machen fehlgeschlagen",
      undoNotMoved: ({ label, folder }) =>
        `${label}: Der Mailserver hat sie nicht zurückverschoben. ${folder ? `Sie liegt weiterhin in ${folder}.` : "Sie wurde nicht zurückverschoben."}`,
      somePlacementsQueued: "einige Zuordnungen wurden bereits eingereiht",
      noProviderPlacement: "Für diese Unterhaltung ist kein aktiver Anbieterordner verfügbar.",
      actionCouldNotBeQueued: "Die Aktion konnte nicht eingereiht werden.",
      chooseDestinationBeforeMoving: "Wähle vor dem Verschieben einen Zielordner aus.",
      conversationsFailed: ({ failed, total }) => `${failed} von ${total} Unterhaltungen fehlgeschlagen`,
      changeNotApplied: "Die Änderung ist nicht beim Mailserver angekommen",
      changesNotApplied: ({ failed, total }) => `${failed} von ${total} Unterhaltungen wurden auf dem Mailserver nicht geändert`,
      moreNotApplied: ({ count }) => `und ${count} weitere`,
      failureMessageGone: "Die Nachricht wurde in einem anderen Mailprogramm verschoben oder gelöscht.",
      failureMessageChanged: "Die Nachricht wurde in einem anderen Mailprogramm geändert.",
      failureNotAllowed: "Das Mailkonto erlaubt diese Änderung nicht mehr.",
      failureAccessRevoked: "Der Zugriff auf dieses Postfach erlaubt diese Änderung nicht mehr. Wer das Postfach verwaltet, kann helfen.",
      failureSignInEnded:
        "Die Anmeldung des Programms für diese Änderung ist beendet. Die Änderung lässt sich hier wiederholen, oder das Programm wird neu angemeldet.",
      failureAccountBlocked: "Das Dienstkonto für diese Änderung darf sich gerade nicht anmelden. Die Administration kann helfen.",
      failureFolderUnavailable: "Der Ordner ist nicht mehr verfügbar.",
      failureCancelled: "Die Änderung wurde abgebrochen.",
      failureKept:
        "Die Unterhaltung wird aufbewahrt. Cloud löscht sie nicht und verschiebt sie weder in den Papierkorb noch in den Spam-Ordner oder die Entwürfe.",
      failureKeptCopyOnly: "Es ist nur noch die in Cloud aufbewahrte Kopie vorhanden. Der Mailserver kann sie nicht ändern.",
      failureUnclear: "Es ist unklar, ob der Mailserver die Änderung vorgenommen hat. Prüfe die Unterhaltung.",
      failureNotApplied: "Der Mailserver hat die Änderung nicht vorgenommen.",
      tryAgain: "Erneut versuchen",
      countsUnavailableTitle: "Zahlen fehlen",
      countsUnavailable: "Die Zahlen der Ansichten sind gerade nicht verfügbar.",
      mailboxDetailsFailed: "Die Postfachdetails konnten nicht geladen werden",
      preparingMessage: "Nachricht wird vorbereitet…",
      draftCreateFailed: "Der Entwurf konnte nicht erstellt werden",
      localMessageFailed:
        "Der Browser konnte die Nachricht nicht lokal speichern. Gib Speicherplatz für diese Website frei und versuche es erneut.",
      startMessageFailed: "Die neue Nachricht konnte nicht vorbereitet werden",
    },
  },
});
