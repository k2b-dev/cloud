import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import { LocaleProvider } from "@k2b/ui";
import { DEFAULT_MAIL_CONTACT_DIRECTORY } from "../contact-directory-settings";
import type { DraftFolderItem, DraftFolderPage, Mailbox, MailDraft, ScheduledSendPage } from "../contracts";
import { renderDraftBodyHtml } from "../service/compose-renderer";
import type { MailboxPageData, MailListItem, MailWorkspaceMessage } from "../service/workspace";
import type { MailComposeIntentProps } from "./_components/mail-compose-intent-state";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { readMailComposerPanesFromCookieHeader } from "./_components/mail-composer-panes";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import { mailTestRow } from "./_components/mail-list-test-fixtures";
import { summaryState } from "./_components/mail-summary-fixtures";
import { readMailUserPreferencesFromCookieHeader } from "./_components/mail-user-preferences";
import { readMailWorkspacePreferences } from "./_components/mail-workspace-preferences";
import type { MailDraftReaderData } from "./_components/v2/MailDraftReaderV2";
import MailSeedComposePageV2 from "./_components/v2/MailSeedComposePageV2.island";
import { mailboxCodeV2Props } from "./MailboxCodeV2.fixture";
import MailboxCodeV2 from "./MailboxCodeV2.island";
import MailLandingV2 from "./MailLandingV2.island";
import MailWorkspaceV2 from "./MailWorkspaceV2.island";
import { type DraftFileShown, mailDraftView } from "./mail-draft-view";
import { mailboxData, sidebar } from "./mail-shell.browser-fixture";
import { MAIL_V2_NOW } from "./mail-v2.browser-clock";
import { mailPageMessages } from "./pages-messages";

/*
 * Mail's mailbox on the v2 with the invented conversations of the approved v2 mockup (mail.html): the real
 * island, controller and SSR, only the data is made up. The tests freeze the clock at `MAIL_V2_NOW`.
 */

const minutesAgo = (now: number, minutes: number) => new Date(now - minutes * 60_000).toISOString();

/** The unsaved new message of `?seedPage=1`, as the browser holds it for Mira until it is saved. */
export const MAIL_V2_SEED_ID = "20000000-0000-4000-8000-0000000000c1";
/** The mailbox's own sender, by a public id as the server's contracts take it. */
export const MAIL_V2_SENDER = "Send01";
export const mailV2SeedStorage = (createdAt: string): Record<string, string> => {
  const key = `cloud:mail:draft-seed:Box001:${MAIL_V2_SEED_ID}`;
  const content = {
    quoteSource: null,
    senderIdentityId: MAIL_V2_SENDER,
    to: [{ name: null, address: "petra.lindqvist@example.org" }],
    cc: [],
    bcc: [],
    subject: "Termin Küche",
    body: "",
    format: "markdown",
    priority: "normal",
    requestDeliveryReceipt: false,
    requestReadReceipt: false,
  };
  const seed = {
    id: MAIL_V2_SEED_ID,
    mailboxId: "Box001",
    conversationId: null,
    intent: "new",
    sourceMessageId: null,
    derivedFromMessageId: null,
    derivationKind: null,
    content,
    attachments: [],
    origin: { kind: "compose", input: content },
    createdAt,
  };
  // the user's own Mail storage (openMailUserDraftStorage): the entry and when it expires
  return {
    [`cloud:user:user-mira:mail:${key}`]: JSON.stringify(seed),
    [`cloud:user:user-mira:mail-expiry:${key}`]: String(Date.parse(createdAt) + 7 * 24 * 60 * 60_000),
  };
};
const DAY = 24 * 60;
/** The demo's signature, as the mockup shows it under the reply. */
export const MAIL_V2_SIGNATURE = { id: "DemSig", name: "Kontakt", text: "Mira Solberg\nTischlerei Solberg & Kramer" };

const people = [
  { id: "user-mira", displayName: "Mira Solberg" },
  { id: "user-frieda", displayName: "Frieda Thal" },
  { id: "user-jan", displayName: "Jan Kessler" },
  { id: "user-ada", displayName: "Ada Renz" },
].map((user) => ({ ...user, uid: user.id, avatarHash: null, scope: "mailbox" as const, permission: "write" as const, description: "" }));

const tag = (id: string, name: string, color: string) => ({
  id,
  mailboxId: "Box001",
  name,
  color,
  revision: 1,
  createdAt: MAIL_V2_NOW,
  updatedAt: MAIL_V2_NOW,
});
const tags = {
  offer: tag("Tag001", "Angebot", "#0f766e"),
  invoice: tag("Tag002", "Rechnung", "#b45309"),
  staff: tag("Tag003", "Personal", "#7c3aed"),
};

type DemoRow = [from: string, subject: string, preview: string, minutes: number, overrides: Partial<MailListItem>];
const rows: DemoRow[] = [
  [
    "Holzwerk Brandt",
    "Angebot Eichenplatten – Liefertermin",
    "Guten Tag Frau Solberg, die Platten können wir in KW 49 liefern …",
    18,
    { messageCount: 3, unread: false, localTags: [tags.offer], attachmentCount: 2, assigneeUserIds: ["user-mira"], workStatus: "waiting" },
  ],
  [
    "Jonas Hartwig",
    "Frage zur Rechnung 2026-1184",
    "Hallo, auf der Rechnung steht ein anderer Betrag als im Angebot …",
    45,
    { localTags: [tags.invoice] },
  ],
  [
    "Stadtwerke Auental",
    "Zählerwechsel am 02.12.",
    "Sehr geehrte Damen und Herren, wir tauschen an diesem Tag …",
    70,
    { snoozedUntil: "2026-11-30T07:00:00.000Z" },
  ],
  [
    "Petra Lindqvist",
    "Küche Maß nehmen – Terminvorschlag",
    "Dienstag oder Donnerstag ab 16 Uhr würde bei uns passen …",
    DAY + 60,
    { messageCount: 2, unread: false, workStatus: "waiting", assigneeUserIds: ["user-frieda"] },
  ],
  [
    "Lackfabrik Nordhaus",
    "Preisliste 2027",
    "Anbei erhalten Sie unsere neue Preisliste, gültig ab 1. Januar …",
    DAY + 180,
    { attachmentCount: 1 },
  ],
  [
    "Architekturbüro Winter",
    "Re: Treppe Haus am Hang",
    "Danke für die Zeichnung. Wir brauchen noch die Höhe des …",
    2 * DAY + 60,
    {
      messageCount: 4,
      unread: false,
      assigneeUserIds: ["user-jan"],
      drafts: { count: 1, editors: [{ kind: "user", id: "user-jan", displayName: "Jan Kessler" }] },
    },
  ],
  ["Bauhof Nordtal", "Abholung Altholz", "Der Container steht ab Montag bereit, Abholung nach Anruf.", 2 * DAY + 120, { unread: false }],
  [
    "Familie Oswald",
    "Erinnerung: offenes Angebot Einbauschrank",
    "Das Angebot vom 02.11. läuft am 30.11. aus. Soll ich …",
    3 * DAY + 60,
    {
      unread: false,
      drafts: { count: 1, editors: [{ kind: "service_account", id: "sa-gustav", displayName: "Gustav" }], suggestedBy: "Gustav" },
    },
  ],
  [
    "Karla Oswald",
    "Bewerbung um einen Ausbildungsplatz",
    "Sehr geehrte Frau Renz, hiermit bewerbe ich mich …",
    4 * DAY + 60,
    { unread: false, localTags: [tags.staff], attachmentCount: 1, kept: true },
  ],
  ["Spedition Falk", "Lieferavis 4471", "Ihre Sendung wird am 23.11. zwischen 7 und 11 Uhr zugestellt.", 4 * DAY + 120, { unread: false }],
];

// A self-contained, table-based HTML mail for the same sandbox in classic and chat.
const newsletter = `<div style="width:100%;max-width:520px;box-sizing:border-box;border:1px solid #e6e8e4;border-radius:8px;overflow:hidden;background:#fffefa;color:#183932;font:14px/21px system-ui">
<div style="padding:14px 18px;font:bold 21px/1 Georgia"><span style="float:right;font:12px/34px system-ui;color:#676764">Angebot 4471</span><span style="font:700 8px/1 system-ui;letter-spacing:3px">HOLZWERK</span><br>BRANDT</div>
<div style="padding:17px 22px;background:linear-gradient(100deg,#f6e5d2,#e3c19c)"><strong style="font:30px/36px Georgia">Ihre Lieferung</strong><br>Kalenderwoche 49</div>
<div style="padding:16px 22px"><p>Guten Tag Frau Solberg,</p><p>wir halten den Liefertermin in <b>KW 49</b> bis Freitag für Sie frei. Der Angebotspreis bleibt bis dahin gültig.</p>
<table style="width:100%;font-size:13px;border-spacing:0;border-block:1px solid #e9e4dc;margin-block:12px"><tbody>
<tr><td style="padding-block:6px;color:#686862">Material</td><td>Eiche Natur · 14 Platten</td></tr>
<tr><td style="padding:6px 12px 6px 0;color:#686862">Lieferung</td><td>2 Paletten · Einfahrt bitte freihalten</td></tr></tbody></table>
<p>Viele Grüße aus der Werkstatt<br><b>Henrik Brandt</b></p></div></div>`;
const body =
  "<p>Guten Tag Frau Solberg,</p><p>die 14 Platten können wir in KW 49 liefern, wenn die Bestellung bis Freitag bei uns ist. Der Preis aus dem Angebot bleibt bis dahin gültig. Die Lieferung kommt auf zwei Paletten, bitte halten Sie die Einfahrt frei.</p><p>Freundliche Grüße<br>Henrik Brandt</p>";

const message = (
  now: number,
  id: string,
  minutes: number,
  html: string,
  attachments: MailWorkspaceMessage["attachments"],
): MailWorkspaceMessage => ({
  id,
  subject: "Angebot Eichenplatten – Liefertermin",
  messageId: `<${id}@holzwerk-brandt.example>`,
  internalDate: minutesAgo(now, minutes),
  sentAt: minutesAgo(now, minutes),
  from: [{ name: "Holzwerk Brandt", address: "einkauf@holzwerk-brandt.example" }],
  to: [{ name: "Kontakt", address: "kontakt@solberg-kramer.example" }],
  preview: null,
  hasAttachments: attachments.length > 0,
  replyTo: [],
  cc: [],
  flags: ["\\Seen"],
  keywords: [],
  hydrationStatus: "complete",
  attachmentsState: "complete",
  remoteAvailable: true,
  folderId: "Inbox1",
  deletedOnServer: false,
  contentType: "text/html",
  sizeBytes: html.length,
  plainText: html.replace(/<[^>]+>/g, " "),
  sanitizedHtml: html,
  selectedHeaders: {},
  sourceAvailable: true,
  mailingList: null,
  remoteContent: {
    imageIds: [],
    allowedByRule: false,
    allowRules: [],
    sender: "einkauf@holzwerk-brandt.example",
    domain: "holzwerk-brandt.example",
  },
  delivery: null,
  attachments,
});

/** The message as an organization's deny rule leaves it, when the address asks for that state. */
const quarantine = (url: URL, now: number, shown: MailWorkspaceMessage): MailWorkspaceMessage =>
  url.searchParams.get("quarantined") === "1"
    ? {
        ...shown,
        security: {
          risk: "danger",
          verdict: "quarantined",
          findings: [{ code: "admin_deny_policy", title: "", explanation: "" }],
          linksDisabled: true,
          evaluatedAt: new Date(now).toISOString(),
        },
      }
    : shown;

/** `?files=loading|failed|too_large`: the message's text is there, and its files are not. */
const withoutFiles = (url: URL, shown: MailWorkspaceMessage): MailWorkspaceMessage => {
  const state = url.searchParams.get("files");
  return state === "loading" || state === "failed" || state === "too_large"
    ? { ...shown, hydrationStatus: "body", attachmentsState: state }
    : shown;
};

/**
 * `?delivery=<kind>`: the mailbox's own answer after the latest message, whose delivery needs the person, as the
 * server reports it: `undo` (30 s left), `scheduled`, `retrying`, `signin`, `failed`, `partial`, `unclear` or `sentcopy`.
 */
const deliveries: Record<string, (now: number) => Partial<NonNullable<MailWorkspaceMessage["delivery"]>>> = {
  undo: (now) => ({ state: "undo_window", undoUntil: new Date(now + 30_000).toISOString() }),
  scheduled: (now) => ({ state: "scheduled", scheduledAt: new Date(now + 26 * 60 * 60_000).toISOString() }),
  retrying: (now) => ({
    state: "scheduled",
    attempt: 2,
    lastErrorCode: "SMTP_TEMPORARY_FAILURE",
    scheduledAt: new Date(now + 10 * 60_000).toISOString(),
  }),
  signin: () => ({ state: "scheduled", lastErrorCode: "MAILBOX_AUTH_REQUIRED" }),
  failed: () => ({ state: "failed", attempt: 5, lastErrorCode: "SMTP_NO_RECIPIENTS_ACCEPTED" }),
  partial: () => ({
    state: "needs_attention",
    lastErrorCode: "SMTP_PARTIAL_ACCEPTANCE",
    acceptedRecipients: ["einkauf@holzwerk-brandt.example"],
    rejectedRecipients: ["lager@holzwerk-brandt.example"],
  }),
  unclear: () => ({ state: "unknown", lastErrorCode: "AMBIGUOUS_SMTP_OUTCOME" }),
  sentcopy: () => ({ state: "needs_attention", lastErrorCode: "SENT_APPEND_FAILED" }),
};

const answerWithDelivery = (url: URL, now: number): MailWorkspaceMessage[] => {
  const delivery = deliveries[url.searchParams.get("delivery") ?? ""];
  if (!delivery) return [];
  const answer = message(now, "DemoMsg4", 5, "<p>Guten Tag Herr Brandt,</p><p>wir bestellen die 14 Platten wie angeboten.</p>", []);
  return [
    {
      ...answer,
      subject: `Re: ${answer.subject}`,
      from: [{ name: "Kontakt", address: "kontakt@solberg-kramer.example" }],
      to: [
        { name: "Holzwerk Brandt", address: "einkauf@holzwerk-brandt.example" },
        { name: null, address: "lager@holzwerk-brandt.example" },
      ],
      folderId: "Sent1",
      delivery: {
        submissionId: "00000000-0000-4000-8000-0000000000d1",
        draftId: "DrfSent",
        state: "sent",
        attempt: 1,
        maxAttempts: 5,
        scheduledAt: minutesAgo(now, 5),
        undoUntil: null,
        acceptedAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        acceptedRecipients: [],
        rejectedRecipients: [],
        ...delivery(now),
      },
    },
  ];
};

const listErrors = ["invalid_search", "search_failed", "load_failed"] as const;
/** The rows a search finds: each word of it in the subject or the preview, in any case. */
const searched = (rows: MailListItem[], query: string | null): MailListItem[] => {
  const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((row) => words.every((word) => `${row.subject} ${row.preview ?? ""}`.toLowerCase().includes(word)));
};
const listError = (url: URL) => listErrors.find((code) => code === url.searchParams.get("listError")) ?? null;
/** `?inbox=empty` without a folder or in the inbox: nothing waits there, so nothing counts unread or waiting either. */
const emptyInbox = (url: URL) => url.searchParams.get("inbox") === "empty" && (url.searchParams.get("folder") ?? "Inbox1") === "Inbox1";

// the shared fixture's list names are English; the German page names them in German, as the server does
const savedViewNames: Record<string, string> = {
  "Priority view": "Wichtig",
  "Team view": "Team",
  Outbox: "Postausgang",
  Drafts: "Entwürfe",
};

/**
 * The mails received per day of the last 371 days, for explicit requests: quiet weekends, busy
 * Mondays, a few days off and one day of a newsletter flood, fixed by the day (no randomness). `?received=none` is a
 * new mailbox without mail, `?received=huge` one with thousands a day.
 */
export const mailV2ReceivedPerDay = (url: URL, now: number): NonNullable<MailboxPageData["receivedPerDay"]> => {
  const today = new Date(now).toISOString().slice(0, 10);
  const shape = url.searchParams.get("received");
  if (shape === "none") return { today, days: [] };
  const days = Array.from({ length: 371 }, (_, back) => {
    const date = new Date(now - (370 - back) * DAY * 60_000);
    const weekday = (date.getUTCDay() + 6) % 7;
    const index = Math.floor(date.getTime() / (DAY * 60_000));
    const count =
      weekday >= 5
        ? index % 5 === 0
          ? 1
          : 0
        : index % 29 === 0
          ? 0
          : index % 97 === 0
            ? 160
            : ((index * 37) % 11) + (weekday === 0 ? 6 : 1);
    const all = shape === "huge" ? count * 1234 : count;
    // about six in ten came in, the rest went out
    const incoming = Math.ceil(all * 0.6);
    return { date: date.toISOString().slice(0, 10), incoming, sent: all - incoming };
  });
  return { today, days: days.filter((day) => day.incoming + day.sent > 0) };
};

/** The fixture's mailbox as the v2 mockup shows it: "Kontakt" with its folders, ten conversations, the first one open. */
const address = (name: string, mail: string) => ({ name, address: mail });

/** `?folder=Drafts1`: three drafts, a new message, a reply with a file to two people, and one a colleague began; `&empty=1` none. */
const v2Drafts = (url: URL, now: number): DraftFolderPage => {
  const items: DraftFolderItem[] = [
    {
      id: "DemoDrf1",
      conversationId: null,
      intent: "new",
      subject: "Angebot Treppe Haus am Hang",
      to: [address("Architekturbüro Winter", "info@winter-architektur.example")],
      cc: [],
      bcc: [],
      revision: 2,
      attachmentCount: 0,
      bodyPreview: "Guten Tag Frau Winter, anbei unser Angebot für die Treppe aus Eiche …",
      suggestion: false,
      createdByDisplayName: "Mira Solberg",
      updatedAt: minutesAgo(now, 25),
    },
    {
      id: "DemoDrf2",
      conversationId: "Demo01",
      intent: "reply",
      subject: "Re: Angebot Eichenplatten – Liefertermin",
      to: [address("Holzwerk Brandt", "verkauf@holzwerk-brandt.example")],
      cc: [address("Jonas Hartwig", "jonas@solberg-kramer.example")],
      bcc: [],
      revision: 5,
      attachmentCount: 1,
      bodyPreview: "Danke für das Angebot. Wir bestellen die 14 Platten, bitte mit geölten Kanten.",
      suggestion: false,
      createdByDisplayName: "Mira Solberg",
      updatedAt: minutesAgo(now, 3 * 60),
    },
    {
      id: "DemoDrf3",
      conversationId: null,
      intent: "new",
      subject: "",
      to: [],
      cc: [],
      bcc: [],
      revision: 1,
      attachmentCount: 0,
      bodyPreview: "",
      suggestion: false,
      createdByDisplayName: "Jonas Hartwig",
      updatedAt: minutesAgo(now, 2 * DAY),
    },
  ];
  // `&draftView=Drf001` or `&reader=1`: Jan Kroll's draft leads the list, as the mockup's "Entwurf" shows it
  const read: DraftFolderItem = {
    id: "Drf001",
    conversationId: null,
    intent: "new",
    subject: "Re: Treppe Haus am Hang",
    to: [address("Architekturbüro Winter", "planung@architektur-winter.example")],
    cc: [address("Jan Kroll", "jan@solberg-kramer.example")],
    bcc: [],
    revision: 3,
    attachmentCount: 2,
    bodyPreview: "Hallo Herr Winter, die Stufenhöhe beträgt 17,8 cm bei 16 Stufen …",
    suggestion: false,
    createdByDisplayName: "Jan Kroll",
    updatedAt: minutesAgo(now, 3 * 60),
  };
  const shown = url.searchParams.has("empty")
    ? []
    : url.searchParams.has("draftView") || url.searchParams.has("reader")
      ? [read, ...items]
      : items;
  return { items: shown, nextCursor: null, total: shown.length };
};

/** `?scheduled=1`: three sends that wait, one for the mailbox's sign-in and one after a failed try; `&empty=1` none. */
const v2Scheduled = (url: URL, now: number): ScheduledSendPage => {
  const send = (index: number, overrides: Partial<ScheduledSendPage["items"][number]>): ScheduledSendPage["items"][number] => ({
    id: `DemoSnd${index}`,
    commandId: `00000000-0000-4000-8000-00000000000${index}`,
    draftId: `DemoDrS${index}`,
    conversationId: null,
    intent: "new",
    to: [],
    cc: [],
    bcc: [],
    subject: "",
    bodyPreview: "",
    scheduledAt: minutesAgo(now, -90),
    nextAttemptAt: null,
    state: "scheduled",
    attempt: 0,
    lastErrorCode: null,
    lastError: null,
    scheduledBy: { kind: "user", displayName: "Mira Solberg" },
    createdAt: minutesAgo(now, 60),
    ...overrides,
  });
  const items = [
    send(1, {
      to: [address("Familie Oswald", "oswald@example.org")],
      subject: "Ihr Angebot Einbauschrank",
      bodyPreview: "Guten Morgen Familie Oswald, wie besprochen …",
      scheduledAt: minutesAgo(now, -(DAY - 120)),
    }),
    send(2, {
      to: [address("Stadtwerke Auental", "service@stadtwerke-auental.example"), address("Petra Lindqvist", "petra.lindqvist@example.org")],
      subject: "Zählerstand Werkstatt",
      bodyPreview: "Anbei der Zählerstand vom 30.11.",
      scheduledAt: minutesAgo(now, 10),
      lastErrorCode: "MAILBOX_AUTH_REQUIRED",
      lastError: "Sign-in required",
    }),
    send(3, {
      to: [address("Spedition Falk", "dispo@spedition-falk.example")],
      subject: "Re: Lieferavis 4471",
      bodyPreview: "Bitte liefern Sie nach 9 Uhr an die Werkstatt.",
      conversationId: "Demo10",
      intent: "reply",
      scheduledAt: minutesAgo(now, 30),
      nextAttemptAt: minutesAgo(now, -15),
      attempt: 2,
      lastErrorCode: "SMTP_TEMPORARY",
      lastError: "451 Try again later",
      scheduledBy: { kind: "user", displayName: "Jonas Hartwig" },
    }),
  ];
  const shown = url.searchParams.has("empty") ? [] : items;
  return { items: shown, nextCursor: null, total: shown.length };
};

const v2Summary = (url: URL, now: number) => {
  const text = "Brandt liefert 14 Eichenplatten in KW 49, wenn bis Freitag bestellt wird. Offen ist nur, ob die Kanten geölt kommen.";
  const written = {
    summary: text,
    source: "automation" as const,
  };
  switch (url.searchParams.get("summary")) {
    case "new":
      return summaryState({
        ...written,
        generatedAt: minutesAgo(now, 95),
        coveredMessageCount: 3,
        newMessagesSince: 2,
      });
    default:
      return summaryState({ ...written, generatedAt: minutesAgo(now, 25), coveredMessageCount: 3 });
  }
};

/** `?health=degraded`: the mail server did not answer; `?health=auth_required`: the account must sign in again. */
const mailboxTrouble = (url: URL): Partial<Pick<Mailbox, "health" | "healthReason">> => {
  const health = url.searchParams.get("health");
  if (health === "degraded") return { health, healthReason: "Failed to establish connection in required time" };
  if (health === "auth_required") return { health, healthReason: null };
  return {};
};

export const mailV2Data = (url: URL, now: number): MailboxPageData => {
  // The mailbox sends as "Kontakt", so the reply names its sender.
  const source = new URL(url);
  source.searchParams.set("identity", "1");
  const base = mailboxData(source);
  const data = {
    ...base,
    // `?sender=none`: no sender identity, so this mailbox cannot send
    identities: (url.searchParams.get("sender") === "none" ? [] : base.identities).map((identity) => ({
      ...identity,
      id: MAIL_V2_SENDER,
      label: "Kontakt",
      displayName: "Kontakt",
      fromAddress: "kontakt@solberg-kramer.example",
      // The mailbox's signature for this sender (the server renders it, see mail-v2.browser-server.ts).
      defaultSignatureTemplateId: MAIL_V2_SIGNATURE.id,
    })),
  };
  // `?aged=1`: every conversation 425 days older, so the list shows its longest dates ("28. Sept. 2025");
  // `?aged=mixed`: only those before today, so today's rows keep their times beside dates of another year
  const aged = url.searchParams.get("aged");
  const items = rows.map(([from, subject, preview, minutes, overrides], index) =>
    mailTestRow(`Demo${String(index + 1).padStart(2, "0")}`, {
      subject,
      participantLabels: [from],
      ...(index === 1 && url.searchParams.has("longParticipant")
        ? {
            participantLabels: ["Jonas Hartwig · Einkauf und Auftragsabwicklung"],
            participantAddress: "jonas.hartwig@example.org",
            subject: "Frage zur Rechnung 2026-1184 und zum vereinbarten Nachlass für die zweite Lieferung",
          }
        : {}),
      participantSummary: from,
      preview,
      latestMessageAt: minutesAgo(now, minutes + (aged === "1" || (aged === "mixed" && minutes >= DAY) ? 425 * DAY : 0)),
      ...overrides,
      ...(url.searchParams.has("busyDraft") && overrides.drafts
        ? {
            subject: "Re: Treppe Haus am Hang – " + "Ausführungszeichnung".repeat(12),
            workStatus: "waiting" as const,
            localTags: [tags.invoice],
            attachmentCount: 3,
            kept: true,
          }
        : {}),
      // the answer `?delivery=` adds is one more message of the first conversation
      ...(index === 0 && answerWithDelivery(url, now).length > 0 ? { messageCount: 4 } : {}),
    }),
  );
  // Two full pages of conversations for the scroll and keyboard tests.
  const second = url.searchParams.get("cursor") === "next50";
  const paged = url.searchParams.has("paged") || second;
  if (paged) {
    if (second) items.length = 0;
    while (items.length < 50) {
      const number = (second ? 51 : 1) + items.length;
      items.push(mailTestRow(`Paged${number}`, { latestMessageAt: minutesAgo(now, number * DAY) }));
    }
  }
  const german = url.searchParams.get("locale") !== "en";
  const selected = url.searchParams.get("conversation");
  const open = selected === "Demo01";
  // `?sameConversation=1`: the list of single messages shows two hits of one conversation
  if (url.searchParams.has("sameConversation")) {
    items.splice(2);
    for (const item of items) Object.assign(item, { selectionKind: "message", conversationId: "Demo01" });
    // the second one is the conversation's oldest message
    Object.assign(items[1]!, { id: "DemoMsg1" });
  }
  // `?attachmentHit=1`: the search found the first row by a file it holds
  if (url.searchParams.has("attachmentHit"))
    Object.assign(items[0]!, {
      attachmentMatch: {
        attachmentId: "DemoAtt1",
        messageId: "DemoMsg3",
        filename: "Angebot-4471.pdf",
        snippet: null,
        reason: "attachment_name",
      },
    });
  // `?partial=1`: the oldest text failed to load, the next message has none, and three parts of the reader failed
  const partial = url.searchParams.has("partial");
  return {
    ...data,
    listMode: url.searchParams.has("sameConversation") ? "messages" : data.listMode,
    mailbox: {
      ...data.mailbox,
      name: v2Sidebar.mailboxes.find((box) => box.id === data.mailbox.id)?.name ?? data.mailbox.name,
      ...mailboxTrouble(url),
    },
    // The server names the list in the page's language (service/workspace.ts: the mailbox's start, without a folder, is
    // "Alle E-Mails"); the shared fixture's is English.
    listTitle: data.eventsMode
      ? german
        ? "Ereignisse"
        : "Events"
      : german
        ? (savedViewNames[data.listTitle] ?? (data.listTitle === "All mail" ? "Alle E-Mails" : data.listTitle))
        : data.listTitle,
    // The shared fixture's saved views are English; the German page names them in German.
    savedViews: german ? data.savedViews.map((view) => ({ ...view, name: savedViewNames[view.name] ?? view.name })) : data.savedViews,
    folders: data.folders
      .filter(
        (folder) =>
          ["Inbox1", "Drafts1", "Sent1", "Archive1", "Trash1", "Junk1", "Filed1", "Long01"].includes(folder.id) ||
          (folder.id === "Child1" && url.searchParams.has("nested")),
      )
      .map((folder) => ({
        ...folder,
        name: folder.id === "Filed1" ? "Lieferanten" : folder.id === "Long01" ? "Reklamationen" : folder.name,
        unread: folder.id === "Inbox1" && !emptyInbox(url) ? 7 : 0, // the mockup counts only the inbox
        total: folder.id === "Drafts1" ? 3 : folder.total,
      })),
    scheduledCount: 3,
    draftsPage: data.draftsMode ? v2Drafts(url, now) : data.draftsPage,
    // `&reader=1`: a member who may only read the mailbox
    // `&admin=1`: a person who manages the mailbox
    ...(url.searchParams.has("admin") ? { permission: "admin" as const } : {}),
    ...(url.searchParams.has("reader") ? { permission: "read" as const } : {}),
    scheduledPage: data.scheduledMode ? v2Scheduled(url, now) : data.scheduledPage,
    viewCounts: emptyInbox(url)
      ? { ...data.viewCounts, needs_action: 0, mine: 0, waiting: 0 }
      : { ...data.viewCounts, needs_action: 5, mine: 3, waiting: 4, send_problems: url.searchParams.has("sendProblems") ? 1 : 0 },
    // `?listError=<code>`: the list as the server answers a failed load; a search that is not valid brings no rows
    // Drafts, the Outbox and Events list their own entries, never conversations (as the server answers)
    // `?inbox=empty`: the list holds nothing (with `folder`, `q` or `listError` that place is empty)
    listItems:
      listError(url) === "invalid_search" ||
      url.searchParams.get("inbox") === "empty" ||
      data.draftsMode ||
      data.scheduledMode ||
      data.eventsMode
        ? []
        : // `?q=`: the server's hits, as its search finds the words in a subject or preview (any case)
          searched(items, url.searchParams.get("q")),
    // as the server: the page names the people its rows are assigned to (#6133)
    listPeople: Object.fromEntries(
      people
        .filter((person) => items.some((item) => item.assigneeUserIds.includes(person.id)))
        .map((person) => [person.id, { displayName: person.displayName }]),
    ),
    nextListCursor: paged && !second ? "next50" : null,
    listError: listError(url),
    doneTodayCounts: { doneToday: 12, doneByAutomation: 5 },
    // The page does not request the optional daily statistics.
    receivedPerDay: null,
    // as the server: the mailbox's assignable people come with an open conversation only (`loadSelectionDetail`)
    assignableUsers: open ? people : [],
    localTags: Object.values(tags),
    selectedReference: open && url.searchParams.has("withReference") ? "FW-1053" : data.selectedReference,
    selectedSubject: open ? rows[0]![1] : data.selectedSubject,
    detailErrors: partial ? { ...data.detailErrors, summary: "failed", drafts: "failed", comments: "failed" } : data.detailErrors,
    detailMessages: open
      ? [
          // `?pendingText=1`: only the envelope of the oldest message has arrived
          partial || url.searchParams.has("pendingText")
            ? { ...message(now, "DemoMsg1", 3 * DAY, "", []), hydrationStatus: partial ? "failed" : "envelope" }
            : {
                ...message(
                  now,
                  "DemoMsg1",
                  3 * DAY,
                  "<p>Guten Tag,</p><p>wir brauchen 14 Eichenplatten, 40 mm, bis Mitte Dezember.</p>",
                  [],
                ),
                // `?oldestCopy=1`: a second person of the customer reads along in the oldest message
                ...(url.searchParams.has("oldestCopy")
                  ? { cc: [{ name: "Jonas Hartwig", address: "hartwig@holzwerk-brandt.example" }] }
                  : {}),
              },
          {
            ...message(now, "DemoMsg2", 2 * DAY, partial ? "" : "<p>Guten Tag Frau Solberg,</p><p>das Angebot liegt bei.</p>", []),
            ...(url.searchParams.has("branch") || url.searchParams.has("newsletter")
              ? { writer: { name: "Mira Solberg", mine: true }, parentMessageId: "<DemoMsg1@holzwerk-brandt.example>" }
              : {}),
            ...(url.searchParams.has("newsletter")
              ? {
                  preview: "Die Einfahrt ist frei. Könnten Sie uns auch noch den Preis bestätigen?",
                  from: [{ name: "Kontakt", address: "kontakt@solberg-kramer.example" }],
                  to: [{ name: "Henrik Brandt", address: "einkauf@holzwerk-brandt.example" }],
                  sanitizedHtml: "<p>Die Einfahrt ist frei. Könnten Sie uns auch noch den Preis bestätigen?</p>",
                  plainText: "Die Einfahrt ist frei. Könnten Sie uns auch noch den Preis bestätigen?",
                }
              : {}),
          },
          // `?quarantined=1`: an organization's deny rule has blocked the latest message (links and attachments closed)
          quarantine(
            url,
            now,
            withoutFiles(url, {
              ...message(now, "DemoMsg3", 18, url.searchParams.has("newsletter") ? newsletter : body, [
                {
                  id: "DemoAtt1",
                  filename: url.searchParams.has("photo") ? "Eiche.png" : "Angebot-4471.pdf",
                  contentType: url.searchParams.has("photo") ? "image/png" : "application/pdf",
                  sizeBytes: 217_088,
                  contentId: null,
                  checksum: null,
                },
                {
                  id: "DemoAtt2",
                  filename: "Lieferbedingungen.pdf",
                  contentType: "application/pdf",
                  sizeBytes: 98_304,
                  contentId: null,
                  checksum: null,
                },
              ]),
              ...(url.searchParams.has("forwarded")
                ? {
                    subject: "WG: Angebot Eichenplatten",
                    parentMessageId: "<DemoMsg1@holzwerk-brandt.example>",
                    from: [{ name: "Team", address: "team@solberg-kramer.example" }],
                  }
                : url.searchParams.has("newsletter")
                  ? {
                      from: [{ name: "Henrik Brandt", address: "einkauf@holzwerk-brandt.example" }],
                      parentMessageId: "<DemoMsg2@holzwerk-brandt.example>",
                    }
                  : url.searchParams.has("branch")
                    ? { writer: { name: "Ada Renz", mine: false }, parentMessageId: "<DemoMsg1@holzwerk-brandt.example>" }
                    : {}),
            }),
          ),
          ...answerWithDelivery(url, now),
        ]
      : data.detailMessages,
    conversationSummary: open ? v2Summary(url, now) : data.conversationSummary,
    collaborationState: open
      ? {
          conversationId: "Demo01",
          assignees: [people[0]!],
          workStatus: "waiting",
          snoozedUntil: null,
          revision: 1,
        }
      : data.collaborationState,
    conversationLocalTags: open
      ? {
          conversationId: "Demo01",
          conversationRevision: url.searchParams.has("extraTag") ? 2 : 1,
          tags: url.searchParams.has("extraTag") ? [tags.offer, tags.invoice] : [tags.offer],
        }
      : data.conversationLocalTags,
    comments: open
      ? [
          {
            ...(url.searchParams.has("earlierSummary")
              ? { summary: { source: "automation" as const, generatedAt: minutesAgo(now, DAY) } }
              : {}),
            id: "DemoNote1",
            conversationId: "Demo01",
            body: "Brandt war bei der letzten Lieferung zwei Tage zu spät. Bitte Termin **schriftlich** bestätigen lassen.",
            author: { kind: "user" as const, id: "user-ada", displayName: "Ada Renz", avatarHash: null },
            referencedMessageId: null,
            revision: 1,
            canEdit: false,
            canDelete: false,
            editedAt: null,
            deletedAt: null,
            createdAt: minutesAgo(now, DAY - 6 * 60 + 2),
            updatedAt: minutesAgo(now, DAY - 6 * 60 + 2),
          },
          // Mira's own note, which she may edit and delete, and one that was deleted
          {
            id: "DemoNote2",
            conversationId: "Demo01",
            body: "Ich rufe Brandt morgen früh an und frage nach den Kanten.",
            author: { kind: "user" as const, id: "user-mira", displayName: "Mira Solberg", avatarHash: null },
            referencedMessageId: null,
            revision: 2,
            canEdit: true,
            canDelete: true,
            editedAt: null,
            deletedAt: null,
            createdAt: minutesAgo(now, 2 * 60),
            updatedAt: minutesAgo(now, 2 * 60),
          },
          {
            id: "DemoNote3",
            conversationId: "Demo01",
            body: null,
            author: { kind: "user" as const, id: "user-jonas", displayName: "Jonas Weber", avatarHash: null },
            referencedMessageId: null,
            revision: 3,
            canEdit: false,
            canDelete: false,
            editedAt: null,
            deletedAt: minutesAgo(now, 3 * 60),
            createdAt: minutesAgo(now, 2 * DAY),
            updatedAt: minutesAgo(now, 3 * 60),
          },
        ]
      : data.comments,
    // `?notes=more`: earlier notes wait behind "Frühere Notizen laden"
    commentsCursor: open && url.searchParams.get("notes") === "more" ? "notes-earlier" : data.commentsCursor,
  };
};

const v2Sidebar = {
  ...sidebar,
  mailboxes: sidebar.mailboxes.map((box, index) => ({
    ...box,
    name: ["Kontakt", "Rechnungen", "Personal", "Mira Solberg", "Archiv 2024"][index] ?? box.name,
  })),
  pinnedMailboxIds: ["Box001"],
};

/**
 * `?compose=choose|nosender|failed`: New message's dialog over the mailbox, choosing the mailbox and its sender; with a
 * mailbox without a verified sender; with one whose senders do not load.
 */
const composeIntent = (state: string | null): MailComposeIntentProps | undefined =>
  state === "choose" || state === "nosender" || state === "failed"
    ? {
        mailboxes: [
          { id: "Box001", name: "Kontakt", description: null, canManage: true },
          { id: "Box002", name: "Rechnungen", description: null, canManage: false },
          { id: "Box003", name: "Personal", description: null, canManage: true },
          { id: "Box005", name: "Archiv 2024", description: null, canManage: true },
        ],
        initialMailboxId: { choose: "Box001", nosender: "Box003", failed: "Box005" }[state],
        // as the mailbox page asks: the draft starts by itself
        autoStart: true,
        mailto: state === "choose" ? "mailto:petra.lindqvist@example.org?subject=Termin%20K%C3%BCche" : null,
        returnHref: null,
        contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
        currentUserEmail: "mira@solberg-kramer.example",
        currentUserId: "user-mira",
      }
    : undefined;

/**
 * `?draftPage=pending|scheduled|sent|discarded`: the composer page of a draft where it stays on v2 (MailComposePageV2):
 * one Gustav wrote that waits for the person's approval to send it, and one that is no longer a draft.
 */
const draftPage = (url: URL, now: number) => {
  const state = url.searchParams.get("draftPage");
  if (state !== "pending" && state !== "scheduled" && state !== "sent" && state !== "discarded") return null;
  const identities = mailV2Data(url, now).identities;
  const stamp = new Date(now - 20 * 60_000).toISOString();
  const draft: MailDraft = {
    id: "Drf001",
    mailboxId: "Box001",
    conversationId: "Demo05",
    intent: "reply",
    sourceMessageId: null,
    derivedFromMessageId: null,
    derivationKind: null,
    quoteSource: null,
    senderIdentityId: identities[0]?.id ?? "Sid001",
    to: [{ name: "Architekturbüro Winter", address: "planung@architektur-winter.example" }],
    cc: [{ name: "Jan Kroll", address: "jan@solberg-kramer.example" }],
    bcc: [],
    subject: "Re: Treppe Haus am Hang",
    body: "Hallo Frau Winter,\n\ndie Stufenhöhe beträgt **17,8 cm** bei 16 Stufen. Die Zeichnung mit den Maßen hängt an.\n\n- Lauflänge 3,40 m\n- Handlauf beidseitig\n\nViele Grüße\nMira Solberg",
    format: "markdown",
    priority: "normal",
    requestDeliveryReceipt: false,
    requestReadReceipt: false,
    attachments: [
      {
        id: "Att001",
        filename: "Treppe-Hang-v3.pdf",
        contentType: "application/pdf",
        byteLength: 412_000,
        contentHash: "0".repeat(64),
        position: 0,
        createdAt: stamp,
      },
    ],
    suggestion: false,
    suggestedBy: null,
    createdBy: { kind: "service_account", serviceAccountId: "sa-gustav", delegatedUserId: "user-mira" },
    lastEditedBy: { kind: "service_account", serviceAccountId: "sa-gustav", delegatedUserId: "user-mira" },
    lastEditedByDisplayName: state === "pending" ? "Gustav" : "Mira Solberg",
    recoveryCopyCount: 0,
    revision: 3,
    state: state === "pending" ? "draft" : state,
    deliveryClass: "normal",
    signatureTemplateId: null,
    createdAt: stamp,
    updatedAt: stamp,
  };
  // the send Gustav asked for, as the platform's list reads it; the chat's title is chat content, not Mail's words
  const chatTitle = "Antwort an Frau Winter";
  const approvals: ApprovalPage =
    state === "pending"
      ? {
          items: [
            {
              id: "00000000-0000-4000-8000-0000000000e1",
              app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
              action: "draft.send",
              assurance: "confirm",
              sentence: "Mail: Den Entwurf „Re: Treppe Haus am Hang“ an Architekturbüro Winter senden",
              // Mail's review of a send, as its capability presents it
              review: {
                locale: "de",
                sentence: {
                  action: "Antwort an Frau Winter senden",
                  running: "Antwort wird gesendet",
                  done: "Antwort gesendet",
                  confirm: "Senden",
                  decline: "Nicht senden",
                },
                slots: {},
                ask: "sends",
              },
              requester: { kind: "chat", appId: "assistant", title: chatTitle, href: "/app/assistant?conversation=chat1" },
              remember: { chat: false, always: false, website: false },
              createdAt: stamp,
              expiresAt: new Date(now + 23 * 60 * 60_000).toISOString(),
            },
          ],
          nextCursor: null,
          count: 1,
          elsewhere: 0,
        }
      : { items: [], nextCursor: null, count: 0, elsewhere: 0 };
  return { draft, identities, approvals };
};

export default function MailV2Fixture(props: {
  source: string;
  locale?: "en" | "de";
  now: number;
  cookieHeader?: string | null;
  /** The fixture server's own origin, which serves the shared typeface. */
  cloudUrl?: string;
}) {
  const url = new URL(props.source, "http://mail.example.test");
  const locale = props.locale ?? "de";
  if (url.pathname === "/app/mail/Box001/code") {
    const code = mailboxCodeV2Props({ locale, tab: "code" });
    return (
      <LocaleProvider locale={locale}>
        <MailboxCodeV2
          {...code}
          mailbox={{ ...code.mailbox, mailbox: { ...code.mailbox.mailbox, id: "Box001" } }}
          sidebar={{
            ...code.sidebar,
            mailboxes: code.sidebar.mailboxes.map((box) => (box.id === "Mb4kd2" ? { ...box, id: "Box001" } : box)),
          }}
          code={{ ...code.code, href: url.pathname }}
        />
      </LocaleProvider>
    );
  }
  // `?draftView=Drf001`: the draft Jan Kroll wrote, read in its mailbox beside the Drafts list (the mockup's "Entwurf");
  // `&reader=1` as a member who may only read, `&review=changed` a review whose version is gone, `&review=worst` the
  // worst a draft brings (break-ui), `&draftPage=pending|scheduled|sent|discarded` one that waits or left
  const review = url.searchParams.get("review");
  const reader = url.searchParams.has("reader");
  const subject = "Re: Treppe Haus am Hang";
  const pages = mailPageMessages.resolve([locale]).t;
  const conversationText = mailConversationUiMessages.resolve([locale]).t;
  const composerText = mailComposerMessages.resolve([locale]).t;
  const dateConfig = { locale, timeZone: "UTC" };
  const stamp = new Date(props.now - 3 * 60 * 60_000).toISOString();
  const readDraft = {
    subject,
    to: [{ name: "Architekturbüro Winter", address: "planung@architektur-winter.example" }],
    cc: [{ name: "Jan Kroll", address: "jan@solberg-kramer.example" }],
    bcc: [],
    body: "Hallo Herr Winter,\n\ndie Stufenhöhe beträgt **17,8 cm** bei 16 Stufen. Die Zeichnung mit den Maßen hängt an.\n\n- Lauflänge 3,40 m\n- Handlauf beidseitig\n\nViele Grüße\nJan Kroll",
    format: "markdown" as const,
    state: "draft" as const,
    lastEditedByDisplayName: "Jan Kroll",
    updatedAt: stamp,
  };
  const readFiles: DraftFileShown[] = [
    { id: "Att001", filename: "Treppe-Hang-v3.pdf", contentType: "application/pdf", byteLength: 1_258_291 },
    { id: "Att002", filename: "Stufenplan.png", contentType: "image/png", byteLength: 286_720 },
  ];
  const waiting = draftPage(url, props.now);
  const long = "Donaudampfschifffahrtsgesellschaftskapitänswitwenrentenversicherungsnachweis";
  const people = Array.from({ length: 24 }, (_, index) => ({
    name: index % 3 === 0 ? null : `Person ${index} ${long}`,
    address: `empfaenger.${index}.${long.toLowerCase()}@architektur-winter-und-partner-gesellschaft.example`,
  }));
  const shown =
    review === "worst"
      ? {
          ...readDraft,
          subject: `AW: WG: ${long} – Rückfrage zur ${long} und allen Anlagen`,
          to: people.slice(0, 16),
          cc: people.slice(16, 22),
          bcc: people.slice(22),
          body: `${long}\n\nhttps://example.org/${"a".repeat(180)}\n\n${"Ein sehr langer Satz ohne Ende ".repeat(40)}`,
          lastEditedByDisplayName: `Maximiliane ${long}`,
        }
      : (waiting?.draft ?? readDraft);
  const files: DraftFileShown[] =
    review === "worst"
      ? Array.from({ length: 12 }, (_, index) => ({
          ...readFiles[0]!,
          id: `Att${String(index).padStart(3, "0")}`,
          filename: `${index}-${long}-${long}.pdf`,
          byteLength: 1024 ** 2 * 37 * (index + 1),
        }))
      : (waiting?.draft.attachments ?? readFiles);
  const draftView = url.searchParams.get("draftView");
  const listHref = `/app/mail/Box001?folder=Drafts1${reader ? "&reader=1" : ""}`;
  const openDraft: MailDraftReaderData | undefined = draftView
    ? {
        draftId: draftView,
        subject: shown.subject || conversationText.noSubject,
        list: { label: locale === "de" ? "Entwürfe" : "Drafts", href: listHref },
        text: {
          attachments: conversationText.attachments,
          noMessageBody: conversationText.noMessageBody,
          to: conversationText.to,
          close: pages.draftClose,
          approvals: pages.draftApprovals,
        },
        ...mailDraftView({
          locale,
          dateConfig,
          mailboxId: "Box001",
          draftId: draftView,
          draft: shown,
          files,
          renderMarkdown: renderDraftBodyHtml,
          rights: reader ? "read" : "edit",
          waiting: (waiting?.approvals.count ?? 0) > 0,
          ...(review === "worst" ? { revision: 120_000, from: `${long} <${long.toLowerCase()}@solberg-kramer.example>` } : {}),
        }),
        ...(review === "changed"
          ? {
              facts: [],
              changed: {
                text: pages.reviewChanged,
                current: { label: pages.openCurrentDraftInline, href: `/app/mail/Box001?folder=Drafts1&draftView=${draftView}` },
              },
            }
          : {}),
        deed: waiting
          ? waiting.draft.state === "draft"
            ? { kind: "link", label: pages.editDraft, icon: "pencil", href: "/app/mail/Box001?conversation=Demo05&draft=Drf001" }
            : { kind: "link", label: composerText.openMessage, icon: "mail-opened", href: "/app/mail/Box001?conversation=Demo05" }
          : reader
            ? {
                kind: "copy",
                label: pages.draftCopy,
                source: { mailboxId: "Box001", draftId: draftView },
                // a reader writes new mail in another mailbox (Rechnungen); `&nowhere=1`: in none
                targetMailboxId: url.searchParams.has("nowhere") ? null : "Box002",
                ...(url.searchParams.has("nowhere") ? { reason: pages.draftCopyNowhere } : {}),
                failed: pages.draftCopyFailed,
              }
            : { kind: "link", label: pages.editDraft, icon: "pencil", href: "/app/mail/Box001?draft=Drf001" },
        ...(waiting && waiting.approvals.count > 0
          ? { approvals: { link: "/app/mail/Box001/compose/Drf001", initial: waiting.approvals } }
          : {}),
        ...(url.searchParams.has("refusedCopy")
          ? { recovery: { revision: 3, currentActor: { kind: "user" as const, id: "Usr001" } } }
          : {}),
      }
    : undefined;
  // `?landing=empty|failed`: /app/mail when it opens no mailbox (none yet, or the read failed)
  const landing = url.searchParams.get("landing");
  if (landing === "empty" || landing === "failed")
    return (
      <LocaleProvider locale={locale}>
        <MailLandingV2
          error={landing === "failed" ? "Die Datenbank ist gerade nicht erreichbar." : null}
          retryHref={props.source}
          currentUserEmail="mira@solberg-kramer.example"
          contactDirectory={DEFAULT_MAIL_CONTACT_DIRECTORY}
        />
      </LocaleProvider>
    );
  // `?seedPage=1`: an unsaved new message in its own window (`MAIL_V2_SEED_ID`, which the browser holds; without it the
  // page says the message is gone)
  if (url.searchParams.get("seedPage") === "1")
    return (
      <LocaleProvider locale={locale}>
        <MailSeedComposePageV2
          mailboxId="Box001"
          currentActor={{ kind: "user", id: "user-mira" }}
          seedId={MAIL_V2_SEED_ID}
          identities={mailV2Data(url, props.now).identities}
          signatures={{ templates: [], personalDefaults: [] }}
          initialPanes={readMailComposerPanesFromCookieHeader(props.cookieHeader ?? "")}
          returnHref="/app/mail/Box001"
          popout
          dateConfig={{ locale, timeZone: "UTC" }}
          canShareAttachments={false}
          canManageMailbox={false}
          currentUserEmail="mira@solberg-kramer.example"
          calendarIntegrationAvailable={false}
          contactDirectory={DEFAULT_MAIL_CONTACT_DIRECTORY}
        />
      </LocaleProvider>
    );
  const data = mailV2Data(url, props.now);
  return (
    <LocaleProvider locale={locale}>
      <MailWorkspaceV2
        now={new Date(props.now).toISOString()}
        data={data}
        requestPath={props.source}
        currentUserId="user-mira"
        currentUserEmail="mira@solberg-kramer.example"
        contactDirectory={DEFAULT_MAIL_CONTACT_DIRECTORY}
        cloudUrl={props.cloudUrl ?? "https://cloud.example"}
        dateConfig={{ locale, timeZone: "UTC" }}
        initialPreferences={readMailWorkspacePreferences(props.cookieHeader ?? "")}
        initialUserPreferences={readMailUserPreferencesFromCookieHeader("", data.mailbox.id)}
        initialTheme="light"
        // `?calendar` turns the calendar integration on, to check that composing still omits insertion
        calendarIntegrationAvailable={url.searchParams.has("calendar")}
        sidebar={
          url.searchParams.has("manyMailboxes")
            ? {
                ...v2Sidebar,
                mailboxes: [
                  ...v2Sidebar.mailboxes.slice(0, 3),
                  ...Array.from({ length: 36 }, (_, index) => ({
                    ...v2Sidebar.mailboxes[0]!,
                    id: `Box${100 + index}`,
                    name: `Team ${index + 1}`,
                  })),
                  ...v2Sidebar.mailboxes.slice(3),
                ],
              }
            : url.searchParams.has("hiddenOpen")
              ? { ...v2Sidebar, hiddenMailboxIds: ["Box001", ...v2Sidebar.hiddenMailboxIds] }
              : v2Sidebar
        }
        compose={composeIntent(url.searchParams.get("compose"))}
        {...(openDraft ? { openDraft } : {})}
      />
    </LocaleProvider>
  );
}
