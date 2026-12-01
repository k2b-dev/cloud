import type { SearchApp, SearchItem } from "../api/search/schemas";
import type { Block } from "../blocks/schema";

/**
 * Invented search answers in the shape of the approved mockup cloud-dev/v2-global-search v9 (scenario 1, "rechnung
 * 2026-118", and scenario 3, "montage" in Notes), for the browser test and its side-by-side images. A small kitchen
 * workshop; every address is example.org.
 */
export const fixtureApps: SearchApp[] = [
  { id: "mail", name: "Mail", icon: "ti ti-mail", accent: "#2563eb", tags: [{ tag: "mail", title: "Mail", description: "Mail only" }] },
  {
    id: "filesv2",
    name: "Dateien",
    icon: "ti ti-folders",
    accent: "#0e7490",
    tags: [{ tag: "file", title: "Dateien", description: "Files only" }],
  },
  {
    id: "grids",
    name: "Grids",
    icon: "ti ti-table",
    accent: "#059669",
    tags: [{ tag: "grid", title: "Grids", description: "Grids only" }],
  },
  {
    id: "assistant",
    name: "Gustav",
    icon: "ti ti-sparkles",
    accent: "#7c3aed",
    tags: [{ tag: "chat", title: "Chats", description: "Chats only" }],
  },
  {
    id: "notebooks",
    name: "Notizen",
    icon: "ti ti-notebook",
    accent: "#c2410c",
    tags: [
      { tag: "note", title: "Notizen", description: "Notes only" },
      { tag: "notebook", title: "Notizbücher", description: "Notebooks only" },
    ],
  },
  {
    id: "spaces",
    name: "Spaces",
    icon: "ti ti-layout-kanban",
    accent: "#db2777",
    tags: [{ tag: "task", title: "Aufgaben", description: "Tasks only" }],
  },
];

const app = (id: string) => fixtureApps.find((entry) => entry.id === id)!;
const row = (
  appId: string,
  id: string,
  fields: Partial<SearchItem> & Pick<SearchItem, "title">,
  tag = app(appId).tags?.[0]?.tag,
): SearchItem => ({
  appId,
  appName: app(appId).name,
  appIcon: app(appId).icon,
  appAccent: app(appId).accent,
  readable: true,
  ref: { type: `${appId}.${id.replace(/\d+$/, "")}`, id },
  href: `/app/${appId}/${id}`,
  tag,
  ...fields,
});
const at = (iso: string) => [{ label: "Datum", value: iso, format: "date-time" as const }];

/** Scenario 1, as each app answers it. */
export const invoiceRows: Record<string, SearchItem[]> = {
  mail: [
    row("mail", "message1", {
      title: "Re: Rechnung 2026-118 – Küche Berger",
      typeName: "Nachricht",
      icon: "ti ti-mail",
      context: "Sabine Berger",
      location: "Buchhaltung",
      preview: "die Rechnung 2026-118 haben wir erhalten, vielen Dank. Die Restzahlung von 8.493,20 € überweisen wir bis Freitag",
      metadata: at("2026-11-29T09:14:00+01:00"),
      actions: [{ action: "conversation.done", input: {}, label: "Erledigt", icon: "ti ti-check" }],
    }),
    row("mail", "message2", {
      title: "Rechnung 2026-118 für Ihre neue Küche",
      typeName: "Nachricht",
      icon: "ti ti-mail",
      context: "Anna Huber",
      preview: "Anhang Rechnung_2026-118.pdf: Rechnung Nr. 2026-118 · Küche Eiche massiv, Montage KW 46 · Gesamt 16.993,20 €",
      metadata: at("2026-11-12T10:05:00+01:00"),
    }),
  ],
  filesv2: [
    row("filesv2", "entry1", {
      title: "Rechnung_2026-118.pdf",
      typeName: "PDF",
      icon: "ti ti-file-type-pdf",
      context: "Buchhaltung / Rechnungen / 2026",
      metadata: at("2026-11-12T10:02:00+01:00"),
    }),
    row("filesv2", "entry2", {
      title: "Lieferschein_2026-118_Berger.pdf",
      typeName: "PDF",
      icon: "ti ti-file-type-pdf",
      context: "Buchhaltung / Lieferscheine / 2026",
      metadata: at("2026-11-09T07:40:00+01:00"),
    }),
  ],
  grids: [
    row("grids", "record1", {
      title: "2026-118 · Sabine & Markus Berger",
      typeName: "Datensatz",
      icon: "ti ti-receipt",
      context: "Rechnungen 2026",
      location: "Rechnungen 2026",
      preview: "Küche Eiche massiv · 16.993,20 € · überfällig",
      metadata: [{ label: "Rechnungsdatum", value: "2026-11-12", format: "date" as const }],
      actions: [
        {
          action: "record.pay",
          input: { amount: 8493.2 },
          label: "Zahlung erfassen",
          icon: "ti ti-cash",
          primary: true,
          ask: "cannot_undo",
        },
        { action: "record.remind", input: {}, label: "Mahnung erstellen", icon: "ti ti-file-alert" },
      ],
    }),
  ],
  assistant: [
    row("assistant", "chat1", {
      title: "Zahlungserinnerung für Rechnung 2026-118",
      typeName: "Chat",
      icon: "ti ti-messages",
      context: "Buchhaltung",
      preview: "Gustav: Ich habe die Zahlungserinnerung für Rechnung 2026-118 als Entwurf vorbereitet",
      metadata: at("2026-11-27T16:20:00+01:00"),
    }),
  ],
};

/** Scenario 3: "montage" in Notes, notes and notebooks. */
export const notesRows: SearchItem[] = [
  row("notebooks", "note1", {
    title: "Montage Küche Berger – Ablauf",
    typeName: "Notiz",
    icon: "ti ti-file-text",
    context: "Werkstatt",
    preview: "Do 03.12. 7:00 Anlieferung, Lastenaufzug bis 9 Uhr; danach Granitplatte",
    metadata: at("2026-11-27T11:00:00+01:00"),
  }),
  row("notebooks", "note2", {
    title: "Checkliste Montage",
    typeName: "Notiz",
    icon: "ti ti-file-text",
    context: "Werkstatt",
    preview: "Wasseranschluss abgesperrt? Steckdosen geprüft? Schutzfolie Boden",
    metadata: at("2026-10-14T08:30:00+02:00"),
  }),
  row(
    "notebooks",
    "notebook1",
    {
      title: "Montagen 2026",
      typeName: "Notizbuch",
      icon: "ti ti-notebook",
      context: "12 Notizen",
      metadata: at("2026-11-27T11:00:00+01:00"),
    },
    "notebook",
  ),
];

/** The reader views the preview loads, by row id. */
export const previewViews: Record<string, Block[]> = {
  message1: [
    {
      kind: "Detail",
      title: "Nachricht",
      items: [
        { label: "Von", value: "Sabine Berger <s.berger@example.org>" },
        { label: "An", value: "Buchhaltung <buchhaltung@example.org>" },
        { label: "Datum", value: "29.11.2026, 09:14" },
      ],
    },
    {
      kind: "Text",
      text:
        "Guten Morgen Frau Huber,\n\ndie Rechnung 2026-118 haben wir erhalten, vielen Dank. Die Küche ist wunderschön geworden.\n\n" +
        "Wir hatten vor der Montage bereits 8.500,00 € angezahlt. Die Restzahlung von 8.493,20 € überweisen wir bis Freitag, den 4. Dezember.\n\n" +
        "Viele Grüße\nSabine Berger",
    },
  ],
  record1: [
    {
      kind: "Stats",
      items: [
        { label: "Brutto", value: "16.993,20 €" },
        { label: "Bezahlt", value: "8.500,00 €", note: "Anzahlung 15.10." },
        // overdue: the open amount reads as a problem, as the mockup marks it
        { label: "Offen", value: "8.493,20 €", note: "fällig seit 26.11.", tone: "amber" },
      ],
    },
    {
      kind: "Detail",
      title: "Felder",
      items: [
        { label: "Rechnungsnr.", value: "2026-118" },
        { label: "Kunde", value: "Sabine & Markus Berger" },
        { label: "Projekt", value: "Küche Eiche massiv, Granit Nero Assoluto" },
        { label: "Rechnungsdatum", value: "12.11.2026" },
        { label: "Fällig", value: "26.11.2026" },
        { label: "Status", value: "overdue", type: "status", states: { overdue: { label: "Überfällig", tone: "warning" } } },
        { label: "Beleg", value: "Rechnung_2026-118.pdf" },
      ],
    },
  ],
};

/** The review Grids answers before a payment runs: Cloud's approval shows it. */
export const paymentReview = {
  locale: "de",
  sentence: {
    action: "Zahlung von 8.493,20 € zu Rechnung 2026-118 erfassen",
    running: "Erfasst die Zahlung",
    done: "Zahlung erfasst",
    confirm: "Erfassen",
    decline: "Ablehnen",
  },
  slots: {},
  ask: "cannot_undo",
};

/**
 * What the person opened recently, as Core answers it for the empty search (mockup scenario 5): each one the row its
 * app's search shows now, with when it was opened.
 */
export const recentItems: (SearchItem & { openedAt: string })[] = [
  { ...invoiceRows.mail![0]!, openedAt: "2026-11-29T09:20:00+01:00" },
  { ...invoiceRows.grids![0]!, openedAt: "2026-11-28T16:00:00+01:00" },
  {
    ...row("filesv2", "entry3", {
      title: "Angebot_2026-087_Berger.pdf",
      typeName: "PDF",
      icon: "ti ti-file-type-pdf",
      context: "Projekte / Küche Berger",
      location: "Projekte / Küche Berger",
      metadata: at("2026-10-02T14:12:00+02:00"),
    }),
    openedAt: "2026-11-27T11:00:00+01:00",
  },
  {
    ...row("notebooks", "note3", {
      title: "Küchenmontage – Checkliste",
      typeName: "Notiz",
      icon: "ti ti-file-text",
      context: "Werkstatt-Handbuch",
      location: "Werkstatt-Handbuch",
      preview: "Vor der Montage: Wände auf Lot prüfen, Wasser- und Stromanschlüsse mit dem Plan abgleichen",
      metadata: [{ label: "Geändert", value: "2026-11-14", format: "date" as const }],
    }),
    openedAt: "2026-11-26T08:00:00+01:00",
  },
  {
    ...row("spaces", "task1", {
      title: "Montage Küche Berger",
      typeName: "Aufgabe",
      icon: "ti ti-checkbox",
      context: "Montageplanung · Geplant",
      location: "Montageplanung",
      preview: "Frist 03.12.2026 · Thomas Brandner, Lukas Meier",
      metadata: [{ label: "Frist", value: "2026-12-03", format: "date" as const }],
      actions: [{ action: "item.complete", input: {}, label: "Erledigt", icon: "ti ti-check", primary: true }],
    }),
    openedAt: "2026-11-25T12:00:00+01:00",
  },
];

/** The apps' new-thing Commands that the empty search offers ("Neue Mail"), as the capability catalog lists them. */
export const commandCatalog = {
  protocolVersion: 2,
  apps: [
    ["mail", "compose", "Neue Mail", "Eine neue Nachricht schreiben", "ti ti-pencil"],
    ["notebooks", "note.compose", "Neue Notiz", "Eine neue Notiz anlegen", "ti ti-file-plus"],
    ["assistant", "chat.compose", "Neuer Chat", "Mit Gustav einen Chat beginnen", "ti ti-sparkles"],
  ].map(([appId, localId, title, description, icon]) => ({
    appId,
    appName: fixtureApps.find((app) => app.id === appId)!.name,
    appDescription: "",
    appIcon: fixtureApps.find((app) => app.id === appId)!.icon,
    manifest: {
      protocolVersion: 2,
      appId,
      manifestHash: "0".repeat(64),
      types: [],
      queries: [],
      actions: [],
      commands: [
        {
          localId,
          title,
          description,
          icon,
          keywords: [],
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          path: `/app/${appId}`,
        },
      ],
    },
  })),
  page: { hasMore: false },
};

/** Mail's mailboxes, which a search inside one offers as chips (mockup scenario 2). */
export const mailboxFilters = [
  { ref: { type: "mail.mailbox", id: "buchhaltung" }, label: "Buchhaltung" },
  { ref: { type: "mail.mailbox", id: "info" }, label: "Info" },
  { ref: { type: "mail.mailbox", id: "werkstatt" }, label: "Werkstatt" },
];

/** Scenario 2, "berger" in all of Mail: mails of three mailboxes, each saying where it lives. */
export const bergerMails: SearchItem[] = [
  { ...invoiceRows.mail![0]!, location: "Buchhaltung" },
  { ...invoiceRows.mail![1]!, location: "Buchhaltung" },
  row("mail", "message4", {
    title: "Aufmaß Küche – Fotos vom Raum",
    typeName: "Nachricht",
    icon: "ti ti-mail",
    context: "Markus Berger",
    location: "Info",
    preview: "wie besprochen die Fotos von der Fensterwand und dem Wasseranschluss",
    metadata: at("2026-10-28T20:11:00+01:00"),
  }),
  row("mail", "message3", {
    title: "Montagetermin Küche Berger – Donnerstag 7 Uhr?",
    typeName: "Nachricht",
    icon: "ti ti-mail",
    context: "Sabine Berger",
    location: "Werkstatt",
    preview: "passt Ihnen Donnerstag, der 3.12., für die Montage? Der Hausmeister öffnet den Lastenaufzug von 7:30 bis 9 Uhr",
    metadata: at("2026-11-28T18:42:00+01:00"),
  }),
];
