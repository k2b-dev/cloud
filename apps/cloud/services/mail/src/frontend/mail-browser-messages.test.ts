import { describe, expect, test } from "bun:test";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { mailConversationListMessages } from "./_components/mail-conversation-list-messages";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import { mailFailureMessages, mailRetry } from "./_components/mail-failure-text";
import { mailMailboxDetailsMessages } from "./_components/mail-mailbox-details-messages";
import { mailMailboxViewMessages } from "./_components/mail-mailbox-view-messages";
import { mailMessageMessages } from "./_components/mail-message-messages";
import { mailReaderMessages } from "./_components/mail-reader-messages";
import { mailPresetDescriptionMessages, mailRemainingMessages } from "./_components/mail-remaining-messages";
import { mailSettingsMessages } from "./_components/mail-settings-messages";
import { mailSidebarMessages } from "./_components/mail-sidebar-messages";
import { mailCodeHistoryMessages } from "./mail-code-history-messages";
import { mailOverviewMessages } from "./mail-overview-messages";
import { mailWorkspaceMessages } from "./mail-workspace-messages";

const catalogs = [
  mailOverviewMessages,
  mailSidebarMessages,
  mailMailboxDetailsMessages,
  mailConversationListMessages,
  mailMessageMessages,
  mailConversationUiMessages,
  mailReaderMessages,
  mailWorkspaceMessages,
  mailComposerMessages,
  mailSettingsMessages,
  mailRemainingMessages,
  mailPresetDescriptionMessages,
  mailMailboxViewMessages,
  mailCodeHistoryMessages,
  mailFailureMessages,
];

describe("Mail browser message catalogs", () => {
  test("provide every German message", () => {
    for (const catalog of catalogs) expect(catalog.check()).toEqual([]);
  });

  test("inherit regional German locales", () => {
    expect(mailOverviewMessages.resolve(["de-CH"]).t.mailboxes).toBe("Postfächer");
    expect(mailSidebarMessages.resolve(["de-DE"]).t.needsAction).toBe("Handlungsbedarf");
    expect(mailWorkspaceMessages.resolve(["de-CH"]).t.moveToFolder).toBe("In Ordner verschieben");
    expect(mailConversationUiMessages.resolve(["de-CH"]).t.scheduled).toBe("Postausgang");
    expect(mailComposerMessages.resolve(["de-CH"]).t.send).toBe("Senden");
    expect(mailSettingsMessages.resolve(["de-CH"]).t.retry).toBe("Erneut versuchen");
    expect(mailRemainingMessages.resolve(["de-CH"]).t.overview).toBe("Übersicht");
  });

  test("falls back to English for unsupported locales", () => {
    expect(mailWorkspaceMessages.resolve(["fr"]).t.moveToFolder).toBe("Move to folder");
    expect(mailConversationUiMessages.resolve(["fr"]).t.scheduled).toBe("Outbox");
    expect(mailComposerMessages.resolve(["fr"]).t.send).toBe("Send");
    expect(mailSettingsMessages.resolve(["fr"]).t.retry).toBe("Retry");
    expect(mailRemainingMessages.resolve(["fr"]).t.overview).toBe("Overview");
  });

  test("a failed place says its reason before the retry, but not the words its title already says", () => {
    const generic = "Mailinglisten konnten nicht geladen werden.";
    expect(mailRetry("de")).toEqual({ text: "Du kannst es {action}.", retryLabel: "erneut versuchen" });
    expect(mailRetry("de", generic, generic).text).toBe("Du kannst es {action}.");
    expect(mailRetry("de", "Mailinglisten konnten nicht geladen werden", generic).text).toBe("Du kannst es {action}.");
    expect(mailRetry("de", "Du bist offline", generic).text).toBe("Du bist offline. Du kannst es {action}.");
    expect(mailRetry("en", "Is the server up?").text).toBe("Is the server up? You can {action}.");
  });

  test("messages in both the mailbox view and the remaining catalog read the same", () => {
    // The view catalog carries the few messages the first script needs; a copy left in the larger catalog must not drift.
    for (const locale of ["en", "de"]) {
      const view: Record<string, unknown> = mailMailboxViewMessages.resolve([locale]).t;
      const remaining: Record<string, unknown> = mailRemainingMessages.resolve([locale]).t;
      const shared = Object.keys(view).filter((key) => key in remaining);
      expect(shared.length).toBeGreaterThan(0);
      for (const key of shared) expect([locale, key, String(remaining[key])]).toEqual([locale, key, String(view[key])]);
    }
  });
});
