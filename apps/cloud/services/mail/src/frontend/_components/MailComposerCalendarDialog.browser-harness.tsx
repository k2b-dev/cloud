import type { MailDraft } from "../../contracts";
import { newCalendarInvitationTries, openMailComposerCalendarDialog } from "./MailComposerCalendarDialog";

declare global {
  interface Window {
    openCalendarInvitation: (options: { locale: "en" | "de"; recipientCount: number }) => void;
    /** What each dialog closed with, in order. */
    calendarInvitations: Array<MailDraft | null>;
  }
}

window.calendarInvitations = [];
/** One draft: what a dialog leaves open goes on in the next one, as in the composer. */
const tries = newCalendarInvitationTries();

window.openCalendarInvitation = ({ locale, recipientCount }) => {
  // Dialogs render outside the island and take the document's language, as in Cloud's pages.
  document.documentElement.lang = locale;
  void openMailComposerCalendarDialog({
    mailboxId: "Box001",
    draftId: "Draft1",
    recipientCount,
    dateConfig: { locale, timeZone: "Europe/Berlin" },
    tries,
  }).then((draft) => window.calendarInvitations.push(draft));
};
