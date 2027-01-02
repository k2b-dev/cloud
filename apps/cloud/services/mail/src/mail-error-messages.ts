import { i18n } from "@k2b/stdlib";

const HYDRATION_FAILURES = ["attachments_too_large", "attachments_failed", "message_too_large", "message_failed"] as const;
/** Why a caller that waits for a whole message never gets it. */
export type HydrationFailure = (typeof HYDRATION_FAILURES)[number];
export const isHydrationFailure = (reason: unknown): reason is HydrationFailure => HYDRATION_FAILURES.some((known) => known === reason);

export const mailErrorMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      senderUnverified: ({ address }: { address: string | null }) =>
        `${address ? `The sender identity ${address}` : "The selected sender identity"} is missing or not verified. Choose another verified sender identity, or ask a mailbox administrator to set it up and verify it in Mail → Mailbox settings → Accounts & identities → Sending identities, then try again.`,
      draftStorageFull:
        "Mail's draft storage is full. Keep your unsent text and try again later. If the problem continues, ask a mailbox administrator to check draft storage.",
      lastAdministrator:
        "A mailbox needs at least one administrator with an active account. First give “Manage” access to another person with an active account, or to a group with an active member.",
      invalidInput: "Check the details, then try again.",
      storageBucketNotText: "The value must be text: “default” or the ID of a connected storage bucket.",
      storageBucketEmpty: "The value is empty, so give “default” or the ID of a connected storage bucket.",
      storageBucketUnknown: "No storage bucket has this ID, so give “default” or the ID of a connected storage bucket.",
      storageBucketDisconnected: "This storage bucket is disconnected, so reconnect it in Administration > Storage or choose another one.",
      remindersOnlyForPeople: "Personal reminders are only for people",
      acknowledgementOnlyForPeople: "Only a person can acknowledge draft consolidation",
      attachmentsBlocked:
        "A mailbox rule closes the attachments and the original of this message. A mailbox administrator can review the rule.",
      attachmentsLoading: "The attachments of this message are still loading. Try again in a moment.",
      attachmentsLoadFailed: "The attachments of this message could not be loaded. Open the message, load them again, then retry.",
      attachmentsTooLarge: "The attachments of this message are too large for Mail to load. Only its text is available here.",
      messageNotLoaded: ({ reason }: { reason: HydrationFailure | null }): string =>
        reason === "attachments_too_large"
          ? "The attachments of this message are too large, and Mail never loads them. Its text can be read without waitForHydration."
          : reason === "attachments_failed"
            ? "The attachments of this message could not be loaded. Its text can be read without waitForHydration. Load the attachments again in Mail before running this handler again."
            : reason === "message_too_large"
              ? "This message is too large, and Mail never loads its content."
              : "Message content could not be loaded. Load it again in Mail before running this handler again.",
      originalUnbuildable:
        "The original of this message cannot be built, because an attachment or its stored data is missing or damaged. The text stays readable.",
      draftMoveNotAllowed: ({ reason }: { reason: string | null }): string =>
        reason === "not_new_message"
          ? "Only a new message can move to another mailbox. Send a reply or forward from its own mailbox."
          : reason === "not_draft_state"
            ? "This draft is scheduled, sending or sent, so it can no longer move to another mailbox."
            : reason === "send_pending"
              ? "A send of this draft is still pending. Wait until it finishes or cancel it, then try again."
              : reason === "same_mailbox"
                ? "The draft is already in this mailbox. Choose a sender of another mailbox to move it."
                : "This draft cannot move to another mailbox.",
    },
    de: {
      senderUnverified: ({ address }: { address: string | null }) =>
        `${address ? `Die Absenderidentität ${address} fehlt oder ist` : "Die gewählte Absenderidentität fehlt oder ist"} nicht bestätigt. Wähle eine andere bestätigte Absenderidentität oder bitte die Postfach-Administration, sie unter Mail → Postfacheinstellungen → Konten und Identitäten → Absenderidentitäten einzurichten und zu bestätigen. Versuche es danach erneut.`,
      draftStorageFull:
        "Der Entwurfsspeicher von Mail ist voll. Sichere deinen ungesendeten Text und versuche es später erneut. Bleibt das Problem bestehen, bitte die Postfach-Administration, den Entwurfsspeicher zu prüfen.",
      lastAdministrator:
        "Ein Postfach braucht mindestens eine Person mit Verwaltungsrechten und aktivem Konto. Gib zuerst einer anderen Person mit aktivem Konto oder einer Gruppe mit aktivem Mitglied den Zugriff „Verwalten“.",
      invalidInput: "Die Angaben sind ungültig. Prüfe sie und versuche es erneut.",
      storageBucketNotText: "Der Wert muss Text sein: „default“ oder die ID eines verbundenen Speicher-Buckets.",
      storageBucketEmpty: "Der Wert ist leer, gib also „default“ oder die ID eines verbundenen Speicher-Buckets an.",
      storageBucketUnknown: "Kein Speicher-Bucket hat diese ID, gib also „default“ oder die ID eines verbundenen Speicher-Buckets an.",
      storageBucketDisconnected:
        "Dieser Speicher-Bucket ist getrennt, verbinde ihn also unter Administration > Speicher neu oder wähle einen anderen.",
      remindersOnlyForPeople: "Persönliche Erinnerungen gibt es nur für Personen",
      acknowledgementOnlyForPeople: "Nur eine Person kann die Zusammenführung von Entwürfen bestätigen",
      attachmentsBlocked:
        "Eine Regel des Postfachs schließt die Anhänge und das Original dieser Nachricht. Die Postfach-Administration kann die Regel prüfen.",
      attachmentsLoading: "Die Anhänge dieser Nachricht werden noch geladen. Versuche es gleich erneut.",
      attachmentsLoadFailed:
        "Die Anhänge dieser Nachricht konnten nicht geladen werden. Öffne die Nachricht, lade sie erneut und versuche es dann noch einmal.",
      attachmentsTooLarge: "Die Anhänge dieser Nachricht sind zu groß, um sie in Mail zu laden. Hier gibt es nur ihren Text.",
      messageNotLoaded: ({ reason }: { reason: HydrationFailure | null }): string =>
        reason === "attachments_too_large"
          ? "Die Anhänge dieser Nachricht sind zu groß, und Mail lädt sie nie. Ihr Text lässt sich ohne waitForHydration lesen."
          : reason === "attachments_failed"
            ? "Die Anhänge dieser Nachricht konnten nicht geladen werden. Ihr Text lässt sich ohne waitForHydration lesen. Lade die Anhänge in Mail erneut, bevor du die Verarbeitung wiederholst."
            : reason === "message_too_large"
              ? "Diese Nachricht ist zu groß, und Mail lädt ihren Inhalt nie."
              : "Der Inhalt der Nachricht konnte nicht geladen werden. Lade ihn in Mail erneut, bevor du die Verarbeitung wiederholst.",
      originalUnbuildable:
        "Das Original dieser Nachricht lässt sich nicht herstellen, weil ein Anhang oder gespeicherte Daten fehlen oder beschädigt sind. Der Text bleibt lesbar.",
      draftMoveNotAllowed: ({ reason }: { reason: string | null }): string =>
        reason === "not_new_message"
          ? "Nur eine neue Nachricht kann in ein anderes Postfach wechseln. Sende Antworten und Weiterleitungen aus ihrem eigenen Postfach."
          : reason === "not_draft_state"
            ? "Dieser Entwurf ist geplant, wird gesendet oder ist gesendet und kann daher nicht mehr in ein anderes Postfach wechseln."
            : reason === "send_pending"
              ? "Ein Senden dieses Entwurfs steht noch aus. Warte, bis es fertig ist, oder brich es ab, und versuche es dann erneut."
              : reason === "same_mailbox"
                ? "Der Entwurf ist schon in diesem Postfach. Wähle einen Absender eines anderen Postfachs, um ihn zu verschieben."
                : "Dieser Entwurf kann nicht in ein anderes Postfach wechseln.",
    },
  },
});
