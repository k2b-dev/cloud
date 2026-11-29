/**
 * Invented data for the v2 frame's browser tests: the bases overview and a base home in three states. `plain` is a
 * small team's Grids, `worst` the break-ui catalogue (long and unbreakable names, one letter, non-Latin, emoji,
 * missing descriptions, huge counts), `huge` a Grids with 1,000 bases and a base with 1,000 tables.
 */
import type { PublicBase, PublicTable } from "../../../api/public-dto";
import type { DocumentsScreenProps } from "../documents/DocumentsScreen";
import { parseDocumentCatalogUrlState } from "../documents/document-catalog-url-state";
import { parseTemplateDocumentsState } from "../documents/template-documents-state";
import type { BasesOverviewProps } from "../overview/BasesOverview";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import type { HomeActivity } from "./base-activity-model";

export type FixtureVariant = "plain" | "worst" | "huge";

export const FIXTURE_REVISION = { revision: "r1", resources: { "base:Bas001": "b1" } };
export const FIXTURE_NOW = "2026-11-25T09:00:00.000Z";
const minutesAgo = (minutes: number) => new Date(Date.parse(FIXTURE_NOW) - minutes * 60_000).toISOString();
const DATE_CONFIG = { locale: "de", timeZone: "Europe/Berlin", firstDayOfWeek: 1 } as const;

const base = (id: string, name: string, description: string | null): PublicBase => ({
  id,
  name,
  description,
  documentDefaults: {},
  createdBy: null,
  deletedAt: null,
  createdAt: "2026-08-01T10:00:00.000Z",
  updatedAt: "2026-08-01T10:00:00.000Z",
});

/** A small company's Grids: as many bases as a team keeps, most described, one not. */
const PLAIN_BASES = [
  base("Bas001", "Werkstatt", "Aufträge, Ersatzteile und Termine"),
  base("Bas002", "Lager Nord", "Bestand und Einlieferungen"),
  base("Bas003", "Kunden", null),
  base("Bas004", "Personal", "Urlaub, Schichten und Schulungen"),
  base("Bas005", "Fuhrpark", "Fahrzeuge, TÜV-Termine und Tankkarten"),
  base("Bas006", "Einkauf", "Lieferanten, Bestellungen und Preise"),
  base("Bas007", "Geräteverleih", "Geräte, Ausleihen und Rückgaben"),
  base("Bas008", "Projekte 2026", "Baustellen, Abnahmen und Mängel"),
  base("Bas009", "Buchhaltung", "Rechnungen, Zahlungen und Mahnungen"),
];

/** What tables of a small company are called, for the recently changed ones. */
const TABLE_NAMES = ["Aufträge", "Bestand", "Kontakte", "Urlaub", "Fahrzeuge", "Bestellungen", "Ausleihen", "Mängel", "Rechnungen"];

const WORST_BASES = [
  base("Bas101", "Ersatzteilverwaltung-und-Reparaturdokumentation-der-Werkstatt-Nordhausen-Ost-2026", null),
  base("Bas102", "X", "Y"),
  base("Bas103", "物流センター東京 – 在庫と出荷", "倉庫ごとの在庫数、入荷、出荷予定を一つの表で管理します。"),
  base("Bas104", "🚚 Fuhrpark 🔧", "Fahrzeuge, TÜV-Termine, Schäden 💥 und Tankkarten"),
  base(
    "Bas105",
    "Kunden",
    "Eine sehr lange Beschreibung, die erklärt, welche Kunden, Ansprechpersonen, Verträge, Zahlungsbedingungen, Mahnstufen und Sonderabsprachen hier stehen und warum.",
  ),
  base("Bas106", "Sozialversicherungsfachangestelltenausbildungsunterlagen", "unbreakable@a-very-long-domain-name-for-testing.example"),
];

const hugeBases = (offset: number) =>
  Array.from({ length: 100 }, (_, index) => {
    const n = offset + index + 1;
    return base(`H${String(n).padStart(5, "0")}`, `Base ${n}`, n % 3 === 0 ? null : `Bereich ${n % 17} · Standort ${n % 9}`);
  });

const TEMPLATES: BasesOverviewProps["templates"] = [
  {
    id: "inventory",
    name: "Inventar",
    description: "Geräte, Ausleihen und Rückgaben",
    icon: "ti ti-package",
    highlights: ["Tabellen für Geräte und Ausleihen", "Formular zur Ausleihe", "App für die Ausgabe"],
  },
  {
    id: "crm",
    name: "CRM",
    description: "Kunden, Kontakte und Angebote",
    icon: "ti ti-address-book",
    highlights: ["Kunden und Kontakte", "Angebote mit Status", "Workflow für Wiedervorlagen"],
  },
];

const stats = (bases: PublicBase[], large = false) =>
  Object.fromEntries(
    bases.map((each, index) => [
      each.id,
      { tableCount: large && index === 1 ? 128_345 : (index * 7) % 23, lastActivityAt: minutesAgo(index * 97 + 3) },
    ]),
  );

/**
 * What `GET /api/grids/bases` answers the base switcher (one page of 100): the plain bases with the Werkstatt's own
 * sign and one other sign; the worst ones without the open base (it is not on the page); 100 of 1,000 when huge.
 */
export const switcherBasesFixture = (variant: FixtureVariant) => {
  const items =
    variant === "huge"
      ? hugeBases(0)
      : variant === "worst"
        ? WORST_BASES
        : PLAIN_BASES.map((each) =>
            each.id === "Bas001"
              ? { ...each, icon: "ti ti-tool", color: "#c2410c" }
              : each.id === "Bas002"
                ? { ...each, icon: "ti ti-box", color: "#0e7490" }
                : each,
          );
  return { items, total: variant === "huge" ? 1000 : items.length, limit: 100, offset: 0 };
};

/** The overview's props for a variant and an address (`q`, `page`, `apps`, `new` are read like the server does). */
export const basesFixture = (variant: FixtureVariant, params: URLSearchParams): Omit<BasesOverviewProps, "state"> => {
  const page = Math.max(1, Number(params.get("page") ?? "1") || 1);
  const all = variant === "huge" ? hugeBases((page - 1) * 100) : variant === "worst" ? WORST_BASES : PLAIN_BASES;
  const search = params.get("q")?.trim().toLowerCase();
  const bases = search ? all.filter((each) => `${each.name} ${each.description ?? ""}`.toLowerCase().includes(search)) : all;
  const apps =
    variant === "plain"
      ? [
          { id: "App0", name: "Annahme-Terminal", icon: "scan", baseName: "Werkstatt" },
          { id: "App1", name: "Geräteausgabe", icon: "package", baseName: "Geräteverleih" },
          { id: "App2", name: "Schichtplan", icon: "calendar", baseName: "Personal" },
        ]
      : Array.from({ length: 8 }, (_, index) => ({
          id: `App${index}`,
          name: variant === "worst" && index === 0 ? "Ausgabe-und-Rücknahme-Terminal-für-Leihgeräte-im-Erdgeschoss" : `App ${index + 1}`,
          icon: index % 2 ? "scan" : null,
          baseName: variant === "worst" && index === 1 ? "物流センター東京" : "Lager Nord",
        }));
  return {
    page,
    bases,
    total: search ? bases.length : variant === "huge" ? 1000 : all.length,
    templates: TEMPLATES,
    baseStats: stats(bases, variant === "worst"),
    recentTables: bases.slice(0, 12).map((each, index) => ({
      id: `Tab${index}`,
      baseId: each.id,
      baseName: each.name,
      name:
        variant === "worst" && index === 0
          ? "Wartungsprotokolle-der-Hebebühnen-und-Druckluftanlagen"
          : variant === "huge"
            ? `Tabelle ${index + 1}`
            : (TABLE_NAMES[index % TABLE_NAMES.length] ?? "Aufträge"),
      icon: null,
      lastActivityAt: minutesAgo(index * 41 + 1),
    })),
    apps: { items: apps, total: variant === "worst" ? 12_480 : apps.length, page: params.get("apps") ? Number(params.get("apps")) : null },
    create: params.get("new"),
    dateConfig: DATE_CONFIG,
  };
};

const table = (id: string, name: string, icon: string | null = null): PublicTable => ({
  id,
  baseId: "Bas001",
  name,
  description: null,
  icon,
  kind: "stored",
  columns: [],
  displayConfig: { mode: "table" },
  auditPolicy: {},
  mutationPolicy: { mode: "all" },
  position: 0,
  disableDirectInsert: false,
  createdAt: "2026-09-09T00:00:00Z",
  updatedAt: "2026-09-09T00:00:00Z",
  deletedAt: null,
});

const tablesOf = (variant: FixtureVariant): PublicTable[] => {
  if (variant === "huge")
    return Array.from({ length: 1000 }, (_, index) => table(`T${String(index).padStart(5, "0")}`, `Tabelle ${index + 1}`));
  if (variant === "worst")
    return [
      table("T1", "Wartungsprotokolle-der-Hebebühnen-und-Druckluftanlagen-im-Werk-Süd"),
      table("T2", "A"),
      table("T3", "在庫 · 東京倉庫", "ti ti-package"),
      table("T4", "📦 Pakete 🚀"),
    ];
  return [
    table("T1", "Aufträge", "ti ti-clipboard-list"),
    table("T2", "Ersatzteile", "ti ti-package"),
    table("T3", "Termine", "ti ti-calendar"),
    table("T4", "Kunden", "ti ti-users"),
    table("T5", "Lieferanten", "ti ti-truck"),
  ];
};

/** A base home's workspace state for a variant; `edit` turns edit mode on, `groups` adds curated groups. */
export const baseHomeFixture = (variant: FixtureVariant, options: { edit: boolean; groups: boolean }): PublicOkWorkspaceState => {
  const tables = tablesOf(variant);
  const first = tables[0]!;
  return {
    kind: "ok",
    base: {
      ...base(
        "Bas001",
        variant === "worst" ? "Ersatzteilverwaltung-und-Reparaturdokumentation-Nordhausen" : "Werkstatt",
        "Aufträge, Ersatzteile und Termine der Werkstatt",
      ),
      // the Werkstatt's own sign, as the mockup draws it (a wrench on its orange); the worst base has none: the Grids sign
      ...(variant === "plain" ? { icon: "ti ti-tool", color: "#c2410c" } : {}),
    },
    title: [{ title: "Werkstatt" }],
    rememberPath: "/app/grids/Bas001",
    adminModeRequested: options.edit,
    editModeToggleHref: options.edit ? "/app/grids/Bas001" : "/app/grids/Bas001?edit=true",
    canManageBase: true,
    canCreateTables: true,
    canUseEditMode: true,
    canUseQueryWorkspace: true,
    liveCursor: null,
    workspaceRevision: FIXTURE_REVISION,
    navigation: {
      revision: 1,
      groups: options.groups
        ? [
            {
              id: "G1",
              name: "Annahme",
              entries: [
                { type: "table", id: first.id },
                { type: "form", id: "F1" },
                ...(tables[3] ? [{ type: "table", id: tables[3].id }] : []),
              ],
            },
            {
              id: "G3",
              name: "Lager",
              entries: [tables[1], tables[4]].flatMap((each) => (each ? [{ type: "table", id: each.id }] : [])),
            },
            {
              id: "G2",
              name: variant === "worst" ? "Auswertungen-und-Berichte-für-die-Geschäftsführung-2026" : "Auswertung",
              entries: [
                { type: "view", id: "V1" },
                { type: "view", id: "V2" },
                { type: "documentTemplate", id: "D1" },
                { type: "workflow", id: "W1" },
              ],
            },
          ]
        : [],
    },
    route: { kind: "overview" },
    catalog: {
      customApps: [
        { id: "A1", name: "Annahme-Terminal", icon: "scan", publishedAt: null },
      ] as unknown as PublicOkWorkspaceState["catalog"]["customApps"],
      workflows: [
        { id: "W1", name: "Rechnung stellen", enabled: true },
        { id: "W2", name: "Erinnerung", enabled: false },
      ] as unknown as PublicOkWorkspaceState["catalog"]["workflows"],
      workflowLaunchers: [],
      workflowLevels: {},
      tables,
      tableLevels: Object.fromEntries(tables.map((each) => [each.id, "admin"])),
      // the catalog counts each table up to one past 10,000; the worst base holds more than that in its first table
      recordCounts: Object.fromEntries(
        tables.map((each, index) => [
          each.id,
          (variant === "worst" && index === 0 ? 10_001 : [128, 642, 342, 38, 214][index]) ?? (index * 37) % 400,
        ]),
      ),
      // the base's documents, as the catalog counts them (up to one past the cap)
      documentCount: variant === "worst" ? 10_001 : 214,
      fieldsByTable: {},
      viewsByTable: {
        [first.id]: [
          { id: "V1", tableId: first.id, name: "Offene Aufträge", icon: null, updatedAt: "2026-11-16T08:00:00.000Z" },
          {
            id: "V2",
            tableId: first.id,
            name: variant === "worst" ? "Überfällige-Aufträge-mit-fehlenden-Ersatzteilen" : "Diese Woche",
            icon: null,
            // the newest saved query: Friday, 20 Nov
            updatedAt: "2026-11-20T14:30:00.000Z",
          },
        ] as unknown as PublicOkWorkspaceState["catalog"]["viewsByTable"][string],
      },
      formsByTable: {},
      documentTemplatesByTable: {},
      documentTemplateLevels: {},
      sidebarForms: [
        { form: { id: "F1", tableId: first.id, name: "Auftrag annehmen" }, table: first },
      ] as unknown as PublicOkWorkspaceState["catalog"]["sidebarForms"],
      sidebarDocumentTemplates: [
        { template: { id: "D1", name: "Rechnung" }, table: first },
      ] as unknown as PublicOkWorkspaceState["catalog"]["sidebarDocumentTemplates"],
    },
  } as unknown as PublicOkWorkspaceState;
};

/** Fourteen days of new records with a working week's rhythm: quiet weekends, a busier Monday. */
const fortnight = (scale: number, offset = 0) =>
  Array.from({ length: 14 }, (_, day) => {
    const weekday = (day + offset) % 7;
    return weekday >= 5 ? Math.round(scale * 0.15) : Math.round(scale * (0.6 + ((day * 37 + offset * 11) % 9) / 10));
  });

/**
 * What happens in the base for its home: new records with their days, the exceptions and who changed what last,
 * shaped like the server's HomeActivity (public table ids).
 */
export const homeActivityFixture = (variant: FixtureVariant): HomeActivity => {
  const tables = tablesOf(variant);
  if (variant === "huge")
    return {
      total: 48_210,
      points: fortnight(180),
      tables: Object.fromEntries(
        tables.map((table, index) => [
          table.id,
          { total: (index * 37) % 400, points: index < 200 ? fortnight((index % 9) + 1, index) : null },
        ]),
      ),
      pendingFinalizations: 0,
      failedRuns24h: 0,
      workflows: {},
      documents: null,
      recent: [],
      // who changed each table last: every table of the base, so the home's column is full
      last: Object.fromEntries(
        tables.map((table, index) => [table.id, { updatedAt: minutesAgo(index * 7 + 3), person: { name: `Person ${index % 50}` } }]),
      ),
    };
  const orders = fortnight(variant === "worst" ? 3_400 : 9);
  const parts = fortnight(variant === "worst" ? 40 : 3, 2);
  const people = ["Mira Solberg", "Jonas Kern", "Felix Thal", "Sami Yilmaz"];
  const perTable: HomeActivity["tables"] = {
    [tables[0]!.id]: { total: variant === "worst" ? 128_340_118 : 1_284, points: orders },
    [tables[1]!.id]: { total: variant === "worst" ? 5_092 : 312, points: parts },
    ...(tables[2] ? { [tables[2].id]: { total: 58, points: Array.from({ length: 14 }, () => 0) } } : {}),
    ...(tables[3] ? { [tables[3].id]: { total: variant === "worst" ? 1 : 214, points: fortnight(variant === "worst" ? 0 : 1, 4) } } : {}),
    ...(tables[4] ? { [tables[4].id]: { total: 46, points: fortnight(0.4, 1) } } : {}),
  };
  const series = Object.values(perTable);
  // who changed each table last, as the last changes beside the table say: a person, or an import in the worst case
  const last: HomeActivity["last"] = Object.fromEntries(
    Object.keys(perTable).map((id, index) => [
      id,
      {
        updatedAt: minutesAgo([4, 18, 2_880, 40, 17_280][index] ?? 60),
        person: variant === "worst" && index === 1 ? null : { name: people[index % people.length]! },
      },
    ]),
  );
  return {
    last,
    // the base's figures are the sum of its tables, as the server counts them
    total: series.reduce((sum, each) => sum + each.total, 0),
    points: Array.from({ length: 14 }, (_, day) => series.reduce((sum, each) => sum + (each.points?.[day] ?? 0), 0)),
    tables: perTable,
    pendingFinalizations: variant === "worst" ? 1_204 : 3,
    failedRuns24h: variant === "worst" ? 87 : 4,
    // each workflow's failed runs and its newest run; the one that is off has not run
    workflows: {
      W1: { failed24h: variant === "worst" ? 87 : 4, lastRunAt: minutesAgo(5) },
      W2: { failed24h: 0, lastRunAt: null },
    },
    // the base's documents: the newest made by the workflow; the worst base issued past the counted cap
    documents: {
      total: variant === "worst" ? 10_001 : 214,
      sinceMonday: variant === "worst" ? 1_870 : 11,
      last: { createdAt: minutesAgo(48), person: null, workflow: "Rechnung stellen" },
    },
    recent: [
      ["Küchenfront Eiche", 0, 4],
      ["Hebebühne Wartung", 1, 18],
      [
        variant === "worst" ? "Wartungsprotokoll-der-Hebebühnen-und-Druckluftanlagen-im-Werk-Süd-2026-final" : "Druckluftanlage Halle 3",
        0,
        42,
      ],
      [null, 1, 75],
      ["Empfangstresen", 0, 130],
      ["Regal Archiv", 0, 260],
    ].map(([title, table, minutes], index) => ({
      tableId: tables[Number(table)]?.id ?? tables[0]!.id,
      recordShortId: `REC${String(index + 1).padStart(3, "0")}`,
      title: title as string | null,
      updatedAt: minutesAgo(Number(minutes)),
      // a change by an import or a workflow has no person
      person: variant === "worst" && index === 3 ? null : { name: people[index % people.length]! },
    })),
  };
};

// ── the documents of the Werkstatt (mockup cloud-dev/w4-grids-rest v3, p-docs): invoices and work orders from its
// orders, and a workflow's monthly bundle. `?none` gives a base without documents (the empty tab). ──
const DOCUMENT_PEOPLE: Record<string, string> = {
  "00000000-0000-4000-8000-00000000000a": "Jonas Kern",
  "00000000-0000-4000-8000-00000000000b": "Sami Yilmaz",
  "00000000-0000-4000-8000-00000000000c": "Felix Thal",
  "00000000-0000-4000-8000-00000000000d": "Mira Solberg",
};
const DOCUMENT_PERSON_IDS = Object.keys(DOCUMENT_PEOPLE);
const RECIPIENTS = ["Küche Lindqvist", "Campus-Café Nord", "Paula Brandt", "Haus Bergmann", "Tom Ochs", "Eva Vogt"];
/** As the server pages a list: 100 documents a page, "Weitere laden" under them. */
const DOCUMENT_PAGE = 100;

/** The base's templates as tabs: "Rechnung" makes most, "Auftragsblatt" a few. */
const documentTemplates = (variant: FixtureVariant) => [
  {
    id: "TPL001",
    tableId: "table",
    name: variant === "worst" ? "Rechnung-mit-Leistungsnachweis-und-Zahlungsplan-für-Großkunden" : "Rechnung",
  },
  { id: "TPL002", tableId: "table", name: variant === "worst" ? "作業指示書" : "Auftragsblatt" },
];

const fixtureDocument = (index: number, variant: FixtureVariant) => {
  const worst = variant === "worst";
  // every sixth is a workflow's bundle of several files, every fifth a work order, the others invoices
  const kind = index % 6 === 5 ? "bundle" : index % 5 === 4 ? "order" : "invoice";
  const recipient = RECIPIENTS[index % RECIPIENTS.length]!;
  const serial = String(182 - (index % 182)).padStart(4, "0");
  const number =
    worst && index === 1
      ? "物流-請求書-0001"
      : kind === "bundle"
        ? `EXP-2026-${String(index + 1).padStart(2, "0")}`
        : kind === "order"
          ? `AB-2026-${serial}`
          : `RE-2026-${serial}`;
  const name =
    worst && index === 0
      ? "Rechnung-2026-11-0042-Werkstatt-Nordhausen-Ersatzteile-Druckluftanlage-final-v3.pdf"
      : worst && index === 2
        ? "🧾 Ö.pdf"
        : kind === "bundle"
          ? `Rechnungen-November-${String(index + 1).padStart(2, "0")}.zip`
          : `${kind === "order" ? "Auftragsblatt" : "Rechnung"} ${recipient}.pdf`;
  const template = kind === "bundle" ? null : kind === "order" ? "TPL002" : "TPL001";
  return {
    id: `D${String(index).padStart(5, "0")}`,
    baseId: "Bas001",
    // a template's documents belong to a record of its table; a bundle to the workflow run that made it
    tableId: template ? "table" : null,
    recordId: template ? `record-${index}` : null,
    templateId: template,
    workflowId: template ? null : "WFL001",
    workflowRunId: template ? null : `RUN${index}`,
    number,
    filename: name,
    // one every two days, from the morning of the fixture's day back
    createdAt: minutesAgo(index * 2 * 24 * 60 + 7 * 60),
    tags: [],
    createdBy: DOCUMENT_PERSON_IDS[index % DOCUMENT_PERSON_IDS.length]!,
    // invoices are German e-invoices: their profile names the buyer, the due date (14 days after issue: some still
    // ahead of the fixture's now, some past) and the total it computed; work orders are plain HTML
    ...(kind === "invoice"
      ? {
          renderer: { kind: "profile" as const, id: "de.zugferd.en16931", version: 1 },
          // the profile's own check: unchecked as issued, every ninth with a warning to look at
          validationStatus: index % 9 === 1 ? ("warning" as const) : ("unchecked" as const),
          invoice: {
            buyer: worst && index === 0 ? "Werkstatt-Nordhausen-Ersatzteile-und-Druckluftanlagen-GmbH-&-Co.-KG" : recipient,
            dueDate: minutesAgo(index * 2 * 24 * 60 + 7 * 60 - 14 * 24 * 60).slice(0, 10),
            amount: worst && index === 3 ? "1234567.89" : (45 + ((index * 3733) % 90_000) / 100).toFixed(2),
            currency: "EUR",
          },
        }
      : {
          renderer: { kind: "html" as const },
          validationStatus: null,
        }),
    artifacts: [
      {
        key: kind === "bundle" ? "zip" : "pdf",
        filename: name,
        mimeType: kind === "bundle" ? "application/zip" : "application/pdf",
        sizeBytes: 48_213 + index * 911,
        sha256: "a".repeat(64),
        downloadUrl: `/api/grids/documents/D${index}/artifacts/pdf`,
      },
    ],
    primaryArtifactKey: kind === "bundle" ? "zip" : "pdf",
    downloadUrl: `/api/grids/documents/D${index}/download`,
    sourceRecordCount: null,
    dataSnapshot: null,
  };
};
type FixtureDocument = ReturnType<typeof fixtureDocument>;

const documentCount = (variant: FixtureVariant, params: URLSearchParams) =>
  params.has("none") ? 0 : variant === "huge" ? 1000 : variant === "worst" ? 12 : 18;
const allDocuments = (variant: FixtureVariant, params: URLSearchParams) =>
  Array.from({ length: documentCount(variant, params) }, (_, index) => fixtureDocument(index, variant));
/** The tabs' counts as the server counts them: all documents and those of each template. */
const documentCounts = (items: FixtureDocument[]) => {
  const templates: Record<string, number> = {};
  for (const item of items) if (item.templateId) templates[item.templateId] = (templates[item.templateId] ?? 0) + 1;
  return { total: items.length, templates };
};
/** What both tabs share from the base page: frame, tabs, counts, people; `?document=` opens one. */
const documentsShared = (variant: FixtureVariant, params: URLSearchParams) => {
  const id = params.get("document");
  const everything = allDocuments(variant, params);
  return {
    revision: FIXTURE_REVISION,
    baseId: "Bas001",
    templates: documentTemplates(variant),
    counts: documentCounts(everything),
    documentTemplateLevels: { TPL001: "admin" as const, TPL002: "write" as const },
    linkableWorkflowIds: ["WFL001"],
    initialDocument: id ? (everything.find((each) => each.id === id) ?? null) : null,
    dateConfig: DATE_CONFIG,
    now: FIXTURE_NOW,
  };
};
/** A first page as the server sends it: 100 rows, and how many match only where a search or filter narrows the list. */
const documentPage = (list: FixtureDocument[], narrowed: boolean) => ({
  items: list.slice(0, DOCUMENT_PAGE),
  path: [],
  cursor: list.length > DOCUMENT_PAGE ? `c${DOCUMENT_PAGE}` : null,
  hasMore: list.length > DOCUMENT_PAGE,
  folders: [],
  people: DOCUMENT_PEOPLE,
  ...(narrowed ? { matchCount: list.length } : {}),
});
const documentsFrame = (variant: FixtureVariant, route: "documents" | "documentTemplate", activeKey: string) => {
  const { route: _route, ...frame } = baseHomeFixture(variant, { edit: false, groups: false });
  return { ...frame, route: { kind: route, activeKey } };
};

/** "Alle" of the fixture base: every document, filtered and searched as the address asks. */
export const documentsFixture = (variant: FixtureVariant, params: URLSearchParams): DocumentsScreenProps => {
  const catalog = { ...parseDocumentCatalogUrlState(params), view: "list" as const, path: [] };
  const q = catalog.q.toLowerCase();
  const items = allDocuments(variant, params).filter(
    (each) =>
      (!catalog.workflow || each.workflowId === catalog.workflow) &&
      (!catalog.template || each.templateId === catalog.template) &&
      (!q || `${each.number} ${each.filename}`.toLowerCase().includes(q)),
  );
  if (catalog.sort === "oldest") items.reverse();
  return {
    ...documentsShared(variant, params),
    frame: documentsFrame(variant, "documents", "documentTemplate:all"),
    initialBrowserPage: documentPage(
      items,
      Boolean(catalog.q || catalog.workflow || catalog.template || catalog.table || catalog.mediaType),
    ),
    scope: {
      kind: "all",
      canWriteDocuments: true,
      initialCatalog: catalog,
      facets: {
        workflows: [
          { id: "WFL001", name: variant === "worst" ? "Monatsabschluss-und-Export-an-die-Steuerberatung-2026" : "Monatsabschluss" },
        ],
        templates: documentTemplates(variant).map(({ id, name }) => ({ id, name })),
        tables: [{ id: "table", name: "Aufträge" }],
        mediaTypes: ["application/pdf", "application/zip"],
      },
    },
  };
};

/** The month a document was issued in, in the base's zone ("2026-11"); one formatter for all of them. */
const DOCUMENT_MONTH_OF = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", timeZone: "Europe/Berlin" });

/** The tab of the template "Rechnung": its documents newest first, by the month they were issued in as the address asks. */
export const templateDocumentsFixture = (variant: FixtureVariant, params: URLSearchParams): DocumentsScreenProps => {
  const state = parseTemplateDocumentsState(params);
  const mine = allDocuments(variant, params).filter((each) => each.templateId === "TPL001");
  const month = (iso: string) => DOCUMENT_MONTH_OF.format(new Date(iso));
  const period = state.path.join("-");
  const q = state.q.toLowerCase();
  const items = mine.filter(
    (each) => (!period || month(each.createdAt).startsWith(period)) && (!q || `${each.number} ${each.filename}`.toLowerCase().includes(q)),
  );
  const months = new Map<string, number>();
  for (const each of mine) months.set(month(each.createdAt), (months.get(month(each.createdAt)) ?? 0) + 1);
  const name = documentTemplates(variant)[0]!.name;
  const template = {
    id: "TPL001",
    tableId: "table",
    name,
    description: null,
    enabled: true,
    issuancePolicy: "repeatable" as const,
    position: 0,
    createdAt: "2026-09-09T00:00:00Z",
    updatedAt: "2026-11-20T00:00:00Z",
    renderer: { kind: "html" as const },
  };
  return {
    ...documentsShared(variant, params),
    frame: documentsFrame(variant, "documentTemplate", "documentTemplate:TPL001"),
    initialBrowserPage: documentPage(items, Boolean(state.q || state.path.length > 0)),
    scope: {
      kind: "template",
      table: table("table", "Aufträge", "ti ti-clipboard-list"),
      template,
      // the plain Werkstatt's person manages the template: "Vorlage bearbeiten" stands in the head's "…" menu
      editableTemplate:
        variant === "plain"
          ? {
              ...template,
              source: "from table {table}",
              renderer: {
                kind: "html",
                body: "<h1>{{ record.number }}</h1>",
                numberTemplate: "RE-{{ year }}-{{ seq | pad: 4 }}",
                filenameTemplate: "Rechnung {{ record.customer }}",
              },
              createdBy: null,
              updatedBy: null,
              deletedAt: null,
              numberSeries: null,
            }
          : null,
      canWriteTemplate: true,
      initialRecordId: null,
      initialState: state,
      months: [...months].map(([key, count]) => ({ year: Number(key.slice(0, 4)), month: Number(key.slice(5, 7)), count })),
      numberPreview: variant === "worst" ? "RE-2026-NORDHAUSEN-ERSATZTEILE-000183" : "RE-2026-0183",
      updatedByName: variant === "worst" ? "Maximiliane Wolkenstein-Habsburg-Lothringen" : "Mira Solberg",
    },
  };
};

/** A first page to show in the preview: a drawn invoice, invented, as the platform's picture of a PDF would be. */
export const DOCUMENT_PAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="595" height="842" viewBox="0 0 595 842"><rect width="595" height="842" fill="#fff"/><rect x="56" y="64" width="150" height="18" rx="3" fill="#1f2937"/><g fill="#9ca3af"><rect x="56" y="100" width="210" height="8" rx="4"/><rect x="56" y="116" width="160" height="8" rx="4"/><rect x="380" y="64" width="160" height="8" rx="4"/><rect x="380" y="80" width="120" height="8" rx="4"/></g><g fill="#e5e7eb"><rect x="56" y="180" width="484" height="10" rx="5"/><rect x="56" y="200" width="484" height="10" rx="5"/><rect x="56" y="220" width="340" height="10" rx="5"/></g><rect x="56" y="270" width="484" height="1" fill="#d1d5db"/><g fill="#d1d5db"><rect x="56" y="290" width="260" height="9" rx="4"/><rect x="400" y="290" width="50" height="9" rx="4"/><rect x="480" y="290" width="60" height="9" rx="4"/><rect x="56" y="314" width="220" height="9" rx="4"/><rect x="400" y="314" width="50" height="9" rx="4"/><rect x="480" y="314" width="60" height="9" rx="4"/></g><rect x="420" y="384" width="120" height="12" rx="4" fill="#1f2937"/></svg>`;
