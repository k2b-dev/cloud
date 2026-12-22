import type { CodePageData } from "@k2b/cloud/ssr/code-page";
import { codePageFixture } from "@k2b/cloud/ssr/code-page/code-page.fixture";
import { codeRunsFixture, type RunsFixtureVariant } from "@k2b/cloud/ssr/code-page/v2/runs.fixture";
import { DEFAULT_MAIL_CONTACT_DIRECTORY } from "../contact-directory-settings";
import type { MailFolderView } from "../service/messages";
import type { RetiredRules } from "../service/retired-rules";
import type { MailboxCodePageData } from "../service/workspace";
import type { MailCodeTab } from "./MailboxCodeV2.island";
import { type MailCodeHistoryState, mailCodeHistoryFixture } from "./MailCodeHistory.fixture";
import { type MailCodeCatchUpFixtureState, mailCodeCatchUpFixture } from "./MailCodeTools.fixture";
import type { MailSidebarData } from "./mail-sidebar-data";

const folder = (id: string, name: string, role: string, total: number, unread: number): MailFolderView => ({
  id,
  parentId: null,
  name,
  role,
  providerRole: role,
  configuredRole: null,
  selectable: true,
  display: "everywhere",
  effectiveDisplay: "everywhere",
  displayInheritedFromFolderId: null,
  displayNeutral: false,
  namespaceKinds: ["personal"],
  discoveryState: "active",
  missingSince: null,
  syncStatus: "current",
  total,
  unread,
});

/** Invented mailboxes of a small print shop, as the mockup shows them (Kontakt with its folders, three more). */
export const mailboxCodeV2Mailbox = (locale: "de" | "en"): MailboxCodePageData => ({
  mailbox: { id: "Mb4kd2", name: "Kontakt", health: "active", healthReason: null } as MailboxCodePageData["mailbox"],
  access: { scope: "mailbox", permission: "admin" },
  folders: [
    folder("Fold01", locale === "de" ? "Posteingang" : "Inbox", "inbox", 120, 7),
    folder("Fold02", locale === "de" ? "Entwürfe" : "Drafts", "drafts", 2, 0),
    folder("Fold03", locale === "de" ? "Gesendet" : "Sent", "sent", 410, 0),
    folder("Fold05", "Lieferanten", "", 48, 0),
    folder("Fold06", "Reklamationen", "", 12, 0),
  ],
  viewCounts: { needs_action: 4, mine: 2, unassigned: 3, waiting: 1, done: 9, snoozed: 0, send_problems: 0, recently_active: 7, kept: 0 },
  scheduledCount: 1,
  receivingAddress: "kontakt@druckerei.example",
});

export const mailboxCodeV2Sidebar: MailSidebarData = {
  mailboxes: [
    {
      id: "Mb4kd2",
      name: "Kontakt",
      health: "active",
      healthReason: null,
      accessScope: "mailbox",
      receivingAddress: "kontakt@druckerei.example",
    },
    { id: "Mb7rch", name: "Rechnungen", health: "active", healthReason: null, accessScope: "mailbox", receivingAddress: null },
    { id: "Mb9prs", name: "Personal", health: "active", healthReason: null, accessScope: "mailbox", receivingAddress: null },
    { id: "Mb2ms1", name: "Mira Solberg", health: "active", healthReason: null, accessScope: "mailbox", receivingAddress: null },
    { id: "Mb3old", name: "Archiv 2024", health: "active", healthReason: null, accessScope: "mailbox", receivingAddress: null },
  ],
  pinnedMailboxIds: [],
  hiddenMailboxIds: ["Mb3old"],
  focusNoticeOpen: false,
};

/** The mailbox's rules from before its Code (mockup v4 `mailRules()`): one never ran, one last ran a year before. */
export const mailboxCodeV2Rules = (locale: "de" | "en"): RetiredRules => ({
  items: [
    { name: locale === "de" ? "Anfragen in Ordner Anfragen" : "Requests to folder Requests", lastRunAt: "2026-11-09T16:12:00.000Z" },
    { name: locale === "de" ? "Lieferanten-Rechnungen ablegen" : "File supplier invoices", lastRunAt: "2026-11-09T15:40:00.000Z" },
    {
      name: locale === "de" ? "„Reklamation“ im Betreff markieren" : "Flag “complaint” in the subject",
      lastRunAt: "2026-11-08T09:03:00.000Z",
    },
    { name: locale === "de" ? "Abwesenheitsnotiz Weihnachten" : "Christmas out-of-office", lastRunAt: "2025-12-30T08:00:00.000Z" },
    { name: locale === "de" ? "Großkunden markieren (nie eingeschaltet)" : "Flag key accounts (never on)", lastRunAt: null },
  ],
  total: 5,
});

/** The page's loader names the Code after the mailbox (`owner.title`), as `loadCodePage` does for page.tsx. */
const mailboxCode = (code: CodePageData): CodePageData => ({ ...code, owner: { ...code.owner, title: "Kontakt" } });

/** The props of the v2 Code page in one of its tabs; the Code itself in one of the shared page's states. */
export const mailboxCodeV2Props = (options: {
  locale: "de" | "en";
  tab: MailCodeTab;
  code?: Parameters<typeof codePageFixture>[0];
  history?: MailCodeHistoryState;
  catchUp?: MailCodeCatchUpFixtureState;
  /** null: the person sees no list (assigned conversations only). */
  rules?: RetiredRules | null;
  /** The runs tab's month of mockup v4 instead of `code`; `run` opens today's failed run as the address does (`?run=`), the phone's second screen. */
  runs?: { variant: RunsFixtureVariant; run?: "failed"; filter?: "failed" };
}) => ({
  mailbox: mailboxCodeV2Mailbox(options.locale),
  sidebar: mailboxCodeV2Sidebar,
  code: mailboxCode(
    options.runs
      ? {
          ...codeRunsFixture(options.runs.variant, {
            ...(options.runs.run ? { run: options.runs.run, step: true } : {}),
            ...(options.runs.filter ? { filter: options.runs.filter } : {}),
          }),
          href: "/app/mail/Mb4kd2/code",
        }
      : codePageFixture(options.code ?? "overview", options.locale, "Kontakt"),
  ),
  currentUserEmail: "ada@example.org",
  contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
  tab: options.tab,
  history: options.tab === "history" ? mailCodeHistoryFixture(options.history ?? "tag") : undefined,
  catchUp: options.tab === "catchUp" ? mailCodeCatchUpFixture(options.catchUp ?? "auswahl", options.locale) : undefined,
  rules: options.rules === undefined ? mailboxCodeV2Rules(options.locale) : options.rules,
});
