/**
 * Invented data for the v2 frame's browser tests: the bases overview and a base home in three states. `plain` is a
 * small team's Grids, `worst` the break-ui catalogue (long and unbreakable names, one letter, non-Latin, emoji,
 * missing descriptions, huge counts), `huge` a Grids with 1,000 bases and a base with 1,000 tables.
 */
import type { PublicBase, PublicTable } from "../../../api/public-dto";
import type { BasesOverviewProps } from "../overview/BasesOverview";
import { recordsFilterStatements } from "../records-view/filter-statements";
import { parseRecordsState } from "../records-view/query-url";
import type RecordsView from "../records-view/RecordsView";
import { field } from "../table/database-table.fixture-data";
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

// ── A table's records and an open record (mockup cloud-dev/w4-grids-rest v3, sections p-table and p-detail) ──────

/** The orders' states as a workshop sets them: waiting in orange, in work in blue, ready in green, picked up grey. */
const ORDER_STATES = [
  { id: "open", label: "Offen" },
  { id: "working", label: "In Arbeit", color: "#2563eb" },
  { id: "parts", label: "Wartet auf Teile", color: "#f97316" },
  { id: "ready", label: "Abholbereit", color: "#16a34a" },
  { id: "picked", label: "Abgeholt", color: "#64748b" },
];
const orderField = (id: string, name: string, type: string, position: number, config: Record<string, unknown> = {}, extra = {}) =>
  field({ id, name, type, position, config, tableId: "T1", ...extra });
/** The orders table: number, title, customer (a record of Kunden), mechanic, state, due day, parts and amount show. */
export const ORDER_FIELDS = [
  orderField("nr", "Nr.", "id", 0),
  orderField("text", "Auftrag", "text", 1, {}, { presentable: true }),
  orderField("customer", "Kunde", "relation", 2, { targetTableId: "T4" }),
  orderField("mechanic", "Monteur", "principal", 3),
  orderField("status", "Status", "select", 4, { options: ORDER_STATES }),
  orderField("due", "Fällig", "date", 5),
  orderField("parts", "Teile", "object_list", 6, {
    fields: [
      { id: "part", name: "Teil", type: "text", config: {} },
      { id: "qty", name: "Menge", type: "number", config: { decimalPlaces: 0 } },
      { id: "price", name: "Preis", type: "number", config: { decimalPlaces: 2, unit: "EUR" } },
      { id: "line", name: "Summe", type: "number", config: { decimalPlaces: 2, unit: "EUR" } },
      { id: "stock", name: "Lager", type: "text", config: {} },
    ],
    minItems: 0,
    maxItems: 100,
  }),
  orderField("amount", "Betrag", "number", 7, { decimalPlaces: 2, unit: "EUR", unitPosition: "suffix" }),
  // what the order is beyond the table's columns: the record's page shows these
  orderField("phone", "Telefon", "text", 8, {}, { hideInTable: true }),
  orderField("bike", "Fahrrad", "text", 9, {}, { hideInTable: true }),
  orderField("frame", "Rahmennr.", "id", 10, {}, { hideInTable: true }),
  orderField("pickup", "Abholung", "date", 11, {}, { hideInTable: true }),
  orderField("wish", "Wunsch", "longtext", 12, {}, { hideInTable: true }),
  orderField("photos", "Fotos", "file", 13, {}, { hideInTable: true }),
];
/** Who the orders belong to: the mechanics, and the customers as records of Kunden. */
const ORDER_PEOPLE: Record<string, string> = {
  "u-jonas": "Jonas Kern",
  "u-sami": "Sami Yilmaz",
  "u-felix": "Felix Thal",
  "u-mira": "Mira Solberg",
};
const CUSTOMERS: Record<string, string> = {
  K01: "Küche Lindqvist",
  K02: "Mia Lindqvist",
  K03: "Haus Bergmann",
  K04: "Paula Brandt",
  K05: "Tom Ochs",
  K06: "Campus-Café Nord",
  K07: "Eva Vogt",
  K08: "Bäckerei Sonnenkorn",
};
const part = (name: string, qty: number, price: number, stock = "da") => ({ part: name, qty, price, line: qty * price, stock });
/** The workshop's orders as the mockup shows them: number, title, customer, mechanic, state, due day, parts, amount. */
const ORDER_ROWS: Array<[string, string, string, string | null, string, string, ReturnType<typeof part>[], string]> = [
  ["A-0412", "Bremsen hinten, Zug", "K01", "u-jonas", "parts", "2026-11-23", [part("Bremsbelag B01S", 2, 24.9, "0 · bestellt")], "96.40"],
  [
    "A-0418",
    "Inspektion, Licht hinten",
    "K02",
    "u-jonas",
    "parts",
    "2026-11-30",
    [
      part("Bremsbelag Shimano B01S", 2, 24.9, "0 · bestellt"),
      part("Kette KMC X9", 1, 32.5, "14 da"),
      part("Rücklicht Spanninga Lineo", 1, 19.9, "6 da"),
    ],
    "186.40",
  ],
  ["A-0421", "E-Bike Akku prüfen", "K03", "u-sami", "parts", "2026-12-02", [part("Akku-Kontakt", 1, 18)], "130.00"],
  ["A-0409", "Schaltung einstellen", "K04", "u-felix", "working", "2026-11-24", [], "45.00"],
  ["A-0415", "Laufrad zentrieren, Speichen", "K05", "u-jonas", "working", "2026-11-25", [part("Speichen", 6, 1.6)], "78.60"],
  [
    "A-0416",
    "Lastenrad, Bremse vorne",
    "K06",
    "u-sami",
    "working",
    "2026-11-28",
    [part("Bremsscheibe", 1, 39.9), part("Belag", 2, 14.5), part("Schrauben", 6, 0.4), part("Zug", 1, 6.9)],
    "264.90",
  ],
  ["A-0422", "Kinderrad, neue Reifen", "K07", null, "open", "2026-12-03", [part("Reifen 20″", 2, 19)], "58.00"],
  [
    "A-0423",
    "Lieferrad, Kette und Ritzel",
    "K08",
    "u-mira",
    "open",
    "2026-12-04",
    [part("Kette", 1, 32.5), part("Ritzel", 1, 28)],
    "142.50",
  ],
  ["A-0405", "Rennrad, Lenkerband", "K04", "u-felix", "ready", "2026-11-20", [part("Lenkerband", 1, 24)], "39.00"],
  ["A-0401", "Hollandrad, Licht vorne", "K05", "u-mira", "picked", "2026-11-12", [part("Scheinwerfer", 1, 29)], "54.00"],
];
const orderRecord = (row: (typeof ORDER_ROWS)[number], index: number) => {
  const [nr, text, customer, mechanic, status, due, parts, amount] = row;
  return {
    id: nr === "A-0418" ? "record-detail" : `record-${index}`,
    tableId: "T1",
    data: {
      nr,
      text,
      customer: [customer],
      mechanic: mechanic ? [{ type: "user", id: mechanic }] : null,
      status: [status],
      due,
      parts,
      amount,
      phone: "0171 234 56 78",
      bike: "Gazelle Orange C7 HMB, 2021",
      frame: "GZ21-48317-C",
      pickup: null,
      wish: "Bremsen hinten quietschen, Rücklicht flackert bei Regen. Bitte bis Montag, ich fahre damit zur Arbeit.",
      photos: null,
    } as Record<string, unknown>,
    version: 7,
    createdBy: null,
    updatedBy: null,
    deletedAt: null,
    finalizedAt: null,
    createdAt: "2026-11-25T08:38:00.000Z",
    updatedAt: minutesAgo(20),
  };
};
/** The worst orders: long and unbreakable titles, one letter, non-Latin, emoji, huge amounts, missing values. */
const worstOrders = () =>
  ORDER_ROWS.map(orderRecord).map((record, index) => ({
    ...record,
    data: {
      ...record.data,
      text:
        index === 0
          ? "Inspektion-und-Generalüberholung-des-Lastenrads-mit-Lichtanlage-hinten-und-vorne-2026"
          : index === 1
            ? "X"
            : index === 2
              ? `物流センター東京 · 電動自転車の点検`
              : index === 3
                ? "🚲💥 Sturzschaden"
                : record.data.text,
      nr: index === 0 ? "A-0418-NORTHWIND-2026-SONDERAUFTRAG-0001" : record.data.nr,
      customer: index === 4 ? null : record.data.customer,
      amount: index === 5 ? "987654321.99" : index === 6 ? null : record.data.amount,
      due: index === 6 ? null : record.data.due,
      mechanic: index === 2 ? [{ type: "user", id: "u-long" }] : record.data.mechanic,
    },
  }));
const ordersOf = (variant: FixtureVariant) =>
  variant === "huge"
    ? Array.from({ length: 1000 }, (_, index) => {
        const record = orderRecord(ORDER_ROWS[index % ORDER_ROWS.length]!, index);
        return { ...record, id: `record-${index}`, data: { ...record.data, nr: `A-${String(index + 1).padStart(4, "0")}` } };
      })
    : variant === "worst"
      ? worstOrders()
      : ORDER_ROWS.map(orderRecord);

/** The records page of the orders table for a variant and an address, as the server renders it (`sort`, `rows`, …). */
export const recordsFixture = (variant: FixtureVariant, params: URLSearchParams): Parameters<typeof RecordsView>[0] => {
  // the server reads a table page's statements with the table's fields
  const state = parseRecordsState(params, recordsFilterStatements(ORDER_FIELDS, "de"));
  const frame = baseHomeFixture(variant === "huge" ? "plain" : variant, { edit: params.get("edit") === "true", groups: true });
  const first = frame.catalog.tables[0]!;
  return {
    frame: {
      ...frame,
      catalog: { ...frame.catalog, recordCounts: { ...frame.catalog.recordCounts, [first.id]: variant === "huge" ? 10_001 : 128 } },
      route: { kind: "records", activeKey: `table:${first.id}`, activeTableId: first.id },
    } as Parameters<typeof RecordsView>[0]["frame"],
    revision: FIXTURE_REVISION,
    baseId: "Bas001",
    tableId: first.id,
    tableKind: "stored",
    tableName: first.name,
    tableDescription: null,
    tableIcon: "ti ti-bike",
    tableColumns: [],
    tableUpdatedAt: FIXTURE_NOW,
    tableAuditPolicy: {},
    tableMutationPolicy: { mode: "all" },
    disableDirectInsert: false,
    viewId: null,
    fields: ORDER_FIELDS,
    tables: frame.catalog.tables,
    viewsByTable: frame.catalog.viewsByTable,
    forms: [],
    canReadTable: true,
    canWrite: true,
    canManageTable: true,
    canManageBase: true,
    trashMode: false,
    initialAdminMode: params.get("edit") === "true",
    otherTables: frame.catalog.tables.map((each) => ({ id: each.id, name: each.name })),
    fieldsByTable: { [first.id]: ORDER_FIELDS },
    viewMode: false,
    initialState: { ...state, selectedRecordId: params.get("record") },
    // a first page of 100 with more to load; the plain table holds 128 orders
    initialData: (() => {
      const items = ordersOf(variant);
      // a state statement narrows the orders: the first page of them, and the bounded count of all 37 that match
      const states = params.get("f-status")?.split(",");
      if (states)
        return {
          items: items.filter((item) => states.includes((item.data.status as string[] | null)?.[0] ?? "")),
          nextCursor: "cursor-10",
          matchCount: 37,
        };
      return variant === "huge"
        ? { items: items.slice(0, 100), nextCursor: "cursor-100" }
        : { items, nextCursor: variant === "plain" ? "cursor-10" : null };
    })(),
    initialError: null,
    // a page renders with its live cursor, so it does not read its records again at once
    initialEventCursor: "cursor-1",
    initialSelectedRecord: null,
    initialSelectedRecordDetail: null,
    documentTemplates: [],
    relationLabels: { ...ORDER_PEOPLE, ...CUSTOMERS, "u-long": "Bartholomew Fitzgerald-Northwind von und zu Hohenlohe-Langenburg" },
    viewColumns: undefined,
    groupedExplode: false,
    activeRecordQuery: null,
    displayConfig: { mode: "table" },
    bulkSelectionLaunchers: [],
    recordActionLaunchers: [],
    dateConfig: DATE_CONFIG,
    now: FIXTURE_NOW,
    workspaceRouteKey: `records:${first.id}::false`,
  };
};

/** The history of the open order: who changed what, newest first (notes come from their own address). */
const auditEntry = (
  index: number,
  action: string,
  minutes: number,
  person: { id: string; name: string } | null,
  diff: Record<string, { old: unknown; new: unknown }> | null,
) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  baseId: "Bas001",
  tableId: "T1",
  recordId: "record-detail",
  userId: person?.id ?? null,
  userDisplayName: person?.name ?? null,
  userAvatarHash: null,
  action,
  diff,
  ip: null,
  userAgent: null,
  createdAt: minutesAgo(minutes),
  context: null,
});
const JONAS = { id: "11111111-1111-4111-8111-111111111111", name: "Jonas Kern" };
const SAMI = { id: "22222222-2222-4222-8222-222222222222", name: "Sami Yilmaz" };
const detailHistory = (variant: FixtureVariant) => {
  const base = [
    auditEntry(1, "updated", 60 * 16 + 20, SAMI, { parts: { old: [], new: [{ part: "Bremsbelag Shimano B01S" }] } }),
    auditEntry(2, "updated", 60 * 23 + 48, JONAS, { status: { old: ["open"], new: ["working"] } }),
    auditEntry(3, "workflow.record.created", 60 * 24 + 22, null, null),
  ];
  if (variant !== "worst") return base;
  return [
    auditEntry(
      4,
      "updated",
      30,
      { id: JONAS.id, name: "Bartholomew Fitzgerald-Northwind von und zu Hohenlohe-Langenburg" },
      {
        status: { old: ["working"], new: ["parts"] },
      },
    ),
    ...base,
    ...Array.from({ length: 6 }, (_, index) => auditEntry(10 + index, "file.added", 60 * 30 + index * 60, SAMI, null)),
  ];
};

/** The notes of the open order as the comments address answers them. */
export const recordNotesFixture = (variant: FixtureVariant) => ({
  items: [
    {
      id: "C1",
      authorUserId: JONAS.id,
      authorDisplayName: JONAS.name,
      authorAvatarHash: null,
      body:
        variant === "worst"
          ? "Rücklicht-Kabel war gebrochen und wurde getauscht, https://werkstatt.example.org/auftraege/A-0418/fotos/ruecklicht-kabel-gebrochen-vorher-nachher.jpg zeigt es. Fehlt nur noch der **Belag**."
          : "Rücklicht-Kabel war gebrochen, getauscht. Fehlt nur noch der Belag.",
      deletedAt: null,
      createdAt: minutesAgo(20),
      updatedAt: minutesAgo(20),
    },
  ],
  nextCursor: null,
  permissions: { actorUserId: JONAS.id, canWrite: true, canModerate: false },
});

/** Finalization is on for the orders; the order still lacks its pickup day (the worst order two details). */
export const recordFinalizationFixture = (variant: FixtureVariant) => ({
  enabled: true,
  mode: "direct" as const,
  policyRevision: 1,
  finalized: false,
  finalizedAt: null,
  request: null,
  canResolveRequest: false,
  resolutionDisabledReason: null,
  missing:
    variant === "worst"
      ? [
          { fieldId: "pickup", fieldName: "Abholung", message: "Pflichtfeld" },
          { fieldId: "phone", fieldName: "Telefon", message: "Pflichtfeld" },
        ]
      : [{ fieldId: "pickup", fieldName: "Abholung", message: "Pflichtfeld" }],
  assignedOnFinalization: [],
});

const PHOTOS = (recordId: string) =>
  ["bremse-hinten.jpg", "ruecklicht.jpg"].map((filename, position) => ({
    id: `F${position + 1}`,
    recordId,
    fieldId: "photos",
    position,
    filename,
    mimeType: "image/jpeg",
    sizeBytes: 482_113 - position * 91_093,
    sha256: String(position).repeat(64),
    createdBy: null,
    createdAt: minutesAgo(60 * 24),
  }));

/** The orders table with one order open as a page, as the server renders `?record=…`: its detail comes with it. */
export const recordDetailFixture = (variant: FixtureVariant, params: URLSearchParams): Parameters<typeof RecordsView>[0] => {
  const tablePage = recordsFixture(variant === "huge" ? "plain" : variant, params);
  const recordId = params.get("record") ?? "record-detail";
  const items = tablePage.initialData.items ?? [];
  const found = items.find((item) => item.id === recordId) ?? items[1]!;
  // the worst order: the long title and number, the long customer wish, a huge amount, overdue
  const open =
    variant === "worst" && found.id === "record-detail"
      ? {
          ...found,
          data: {
            ...found.data,
            text: "Inspektion-und-Generalüberholung-des-Lastenrads-mit-Lichtanlage-hinten-und-vorne-2026",
            nr: "A-0418-NORTHWIND-2026-SONDERAUFTRAG-0001",
            due: "2026-11-21",
            amount: "987654321.99",
            frame: "GZ21-48317-C-NORTHWIND-INDUSTRIES-HOLDINGS-0000000000000001",
            wish: "bartholomew.fitzgerald@northwind-industries-holdings.example.com schreibt: Bremsen hinten quietschen, Rücklicht flackert bei Regen, bitte bis Montag, ich fahre damit jeden Tag zur Arbeit und brauche es dringend.",
          },
        }
      : found;
  return {
    ...tablePage,
    initialData: { items: items.map((item) => (item.id === open.id ? open : item)), nextCursor: null },
    initialState: { ...tablePage.initialState, selectedRecordId: open.id },
    initialSelectedRecord: open as Parameters<typeof RecordsView>[0]["initialSelectedRecord"],
    initialSelectedRecordDetail: {
      recordId: open.id,
      relationLabels: {},
      filesByField: { photos: PHOTOS(open.id) },
      documents: { items: [], cursor: null, hasMore: false },
      snapshots: [],
      auditEntries: detailHistory(variant),
      combinedOrigin: null,
      referencedBy: { items: [], nextCursor: null },
    } as unknown as Parameters<typeof RecordsView>[0]["initialSelectedRecordDetail"],
  };
};
