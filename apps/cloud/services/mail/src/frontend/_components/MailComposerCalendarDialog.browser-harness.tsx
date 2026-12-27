import type { MailDraft } from "../../contracts";
import { openMailComposerCalendarDialog } from "./MailComposerCalendarDialog";

declare global {
  interface Window {
    openCalendarInvitation: (options: { locale: "en" | "de"; recipientCount: number }) => void;
    /** What each dialog closed with, in order. */
    calendarInvitations: Array<MailDraft | null>;
  }
}

window.calendarInvitations = [];

window.openCalendarInvitation = ({ locale, recipientCount }) => {
  // Dialogs render outside the island and take the document's language, as in Cloud's pages.
  document.documentElement.lang = locale;
  void openMailComposerCalendarDialog({
    mailboxId: "Box001",
    draftId: "Draft1",
    recipientCount,
    dateConfig: { locale, timeZone: "Europe/Berlin" },
  }).then((draft) => window.calendarInvitations.push(draft));
};
