/**
 * Invented data for the v2 frame's browser tests: the bases overview and a base home in three states. `plain` is a
 * small team's Grids, `worst` the break-ui catalogue (long and unbreakable names, one letter, non-Latin, emoji,
 * missing descriptions, huge counts), `huge` a Grids with 1,000 bases and a base with 1,000 tables.
 */
import type { PublicBase, PublicTable } from "../../../api/public-dto";
import type { BasesOverviewProps } from "../overview/BasesOverview";
import type WorkflowScreen from "../workflows/WorkflowScreen";
import { parseWorkflowUrlState } from "../workflows/workflow-url-state";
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

// ── A workflow with its runs (mockup w4-grids-home v3, section p-flow) ─────────────────────────────────────────

type WorkflowRunFixture = Parameters<typeof WorkflowScreen>[0]["initialOverview"]["runs"]["items"][number];
const RUN_STATES: WorkflowRunFixture["status"][] = [
  "succeeded",
  "succeeded",
  "failed",
  "succeeded",
  "running",
  "needs_attention",
  "succeeded",
];
const RUN_CHANNELS: WorkflowRunFixture["channel"][] = ["record", "schedule", "api", "bulk", "scanner"];

const workflowRun = (index: number, variant: FixtureVariant): WorkflowRunFixture => {
  const status = RUN_STATES[index % RUN_STATES.length]!;
  const created = minutesAgo(index * 37 + 3);
  return {
    id: `R${String(index).padStart(5, "0")}`,
    workflowId: "WFL001",
    launcherId: null,
    baseId: "Bas001",
    workflowRevision: 7,
    mode: index % 9 === 4 ? "dryRun" : "execute",
    channel: RUN_CHANNELS[index % RUN_CHANNELS.length]!,
    actorUserId: null,
    serviceAccountId: null,
    // the order the run read: its name opens it from the run
    inputs: { auftrag: `rec-${String(416 - index).padStart(4, "0")}` },
    status,
    result: null,
    error:
      status === "failed"
        ? {
            code: "workflow.step_failed",
            retryable: false,
            message:
              variant === "worst"
                ? "Die Rechnung konnte nicht erzeugt werden, weil der Kunde Bäckerei-Sonnenkorn-Filiale-Nordhausen-Hauptbahnhof keine Steuernummer hat"
                : "Kunde ohne Steuernummer",
          }
        : null,
    resultMessage: status === "succeeded" ? `Rechnung R-2026-${String(1000 - index).padStart(4, "0")} erzeugt` : null,
    createdAt: created,
    startedAt: status === "queued" ? null : created,
    finishedAt: status === "running" ? null : new Date(Date.parse(created) + 2_400 + index * 90).toISOString(),
  };
};

type WorkflowStepFixture = NonNullable<Parameters<typeof WorkflowScreen>[0]["initialSelectedRun"]>["steps"][number];

/** The way of an open run: the order read, its customer found, the invoice made (or not), the mail sent (or not). */
const workflowSteps = (run: WorkflowRunFixture, variant: FixtureVariant): WorkflowStepFixture[] => {
  const failed = run.status === "failed";
  const at = (offsetMs: number) => new Date(Date.parse(run.startedAt ?? run.createdAt) + offsetMs).toISOString();
  const step = (
    key: string,
    action: string,
    status: WorkflowStepFixture["status"],
    from: number,
    to: number | null,
    outcome: WorkflowStepFixture["outcome"] = null,
  ): WorkflowStepFixture => ({
    runId: run.id,
    key,
    sourcePath: [key],
    iterationPath: [],
    kind: "action",
    action,
    status,
    outcome,
    executionGeneration: 1,
    startedAt: at(from),
    finishedAt: to === null ? null : at(to),
  });
  return [
    step("auftrag", "query", "completed", 0, 100),
    step("kunde", "query", "completed", 100, 300),
    failed
      ? step("rechnung", "generateDocument", "failed", 300, 2_600, {
          error: {
            message:
              variant === "worst"
                ? "Pflichtfeld „Steuernummer der Bäckerei-Sonnenkorn-Filiale-Nordhausen-Hauptbahnhof“ ist leer"
                : "Pflichtfeld „Steuernummer“ ist leer",
          },
        })
      : step("rechnung", "generateDocument", "completed", 300, 2_100),
    failed
      ? step("mail", "sendEmail", "indeterminate", 2_600, 2_600, {
          state: "indeterminate",
          reason: "E-Mail an den Kunden nicht gesendet",
        })
      : step("mail", "sendEmail", "completed", 2_100, 2_400),
  ];
};

/** The runs of the workflow that match the address's filters, newest first, as the server reads them. */
export const workflowRuns = (variant: FixtureVariant, filters: { status: string; channel: string }, count: number) =>
  Array.from({ length: count }, (_, index) => workflowRun(index, variant)).filter(
    (run) => (filters.status === "all" || run.status === filters.status) && (filters.channel === "all" || run.channel === filters.channel),
  );

/** The server's page of runs. */
export const WORKFLOW_RUN_PAGE = 50;

/** The workflow "Rechnung stellen" with its runs; `?run=` opens one, `?status=` and `?channel=` filter them. */
export const workflowFixture = (variant: FixtureVariant, params: URLSearchParams): Parameters<typeof WorkflowScreen>[0] => {
  const filters = parseWorkflowUrlState(params);
  // `?runs=none`: a workflow that never ran; `huge` has 1,000 runs, of which the first page of 50 comes with the page
  const count = params.get("runs") === "none" ? 0 : variant === "huge" ? 1000 : variant === "worst" ? 9 : 24;
  const matching = workflowRuns(variant, filters, count);
  const runs = matching.slice(0, WORKFLOW_RUN_PAGE);
  const frame = baseHomeFixture(variant, { edit: false, groups: false });
  const selected = params.get("run");
  const selectedRun = matching.find((run) => run.id === selected) ?? null;
  const workflow = {
    id: "WFL001",
    baseId: "Bas001",
    name: variant === "worst" ? "Rechnung-stellen-und-an-Buchhaltung-und-Steuerberatung-übergeben" : "Rechnung stellen",
    description: variant === "worst" ? null : "Erzeugt die Rechnung eines erledigten Auftrags und schickt sie an den Kunden.",
    enabled: true,
    revision: 7,
    plan: {
      inputs: [{ name: "auftrag", type: "record", config: { label: "Auftrag" } }],
      bindings: { "inputs.auftrag.table": frame.catalog.tables[0]!.id },
      triggers: [{ kind: "recordEvent" }],
    },
  } as unknown as Parameters<typeof WorkflowScreen>[0]["workflows"][number];
  // the health counts every run of the window, whatever the list's filters
  const every = workflowRuns(variant, { status: "all", channel: "all" }, count);
  const failed = every.filter((run) => run.status === "failed").length;
  const attention = every.filter((run) => run.status === "needs_attention").length;
  const counts = {
    total: count,
    active: Math.min(1, count),
    queued: 0,
    running: Math.min(1, count),
    waiting: 0,
    succeeded: Math.max(0, count - failed - attention - 1),
    failed,
    canceled: 0,
    needsAttention: attention,
    errorRate: count ? Math.round(((failed + attention) / count) * 1000) / 10 : 0,
    avgDurationMs: 2_900,
    p99DurationMs: 8_400,
    lastRunAt: runs[0]?.createdAt ?? null,
  };
  return {
    // the base's "Rechnung stellen" under the short id its runs name (the API's ids have six characters)
    frame: {
      ...frame,
      catalog: {
        ...frame.catalog,
        workflows: frame.catalog.workflows.map((each) => (each.id === "W1" ? { ...each, id: "WFL001" } : each)),
      },
      route: { kind: "workflows", activeKey: "workflow:WFL001" },
    },
    revision: FIXTURE_REVISION,
    baseId: "Bas001",
    tables: frame.catalog.tables,
    activeWorkflow: workflow,
    workflowHref: "/app/grids/Bas001/workflows/WFL001",
    selectedRunId: selectedRun?.id ?? null,
    initialSelectedRun: selectedRun
      ? {
          run: selectedRun,
          inputLabels: {
            [String(selectedRun.inputs.auftrag)]:
              variant === "worst"
                ? "A-0416 Lastenrad-mit-Kindersitz-und-Regenverdeck, Bremse vorne und hinten"
                : "A-0416 Lastenrad, Bremse vorne",
          },
          provenance: { workflowName: workflow.name, actorLabel: "Jonas Kern", serviceAccountLabel: null, launcherName: null },
          steps: workflowSteps(selectedRun, variant),
          stepsTruncated: false,
          documents: { items: [], total: 0, hasMore: false, nextOffset: null },
        }
      : null,
    workflows: [workflow],
    workflowLevels: { WFL001: "admin" },
    canRunActiveWorkflow: true,
    canManageActiveWorkflow: true,
    editMode: false,
    initialOverview: {
      filters,
      stats: {
        window: filters.window,
        series: { bucket: "1h", points: [] },
        ...counts,
        failedLast24h: failed,
        byWorkflow: [{ workflowId: "WFL001", latestStatus: every[0]?.status ?? null, ...counts }],
      },
      runs: { items: runs, nextCursor: matching.length > runs.length ? String(WORKFLOW_RUN_PAGE) : null },
      launchers: [],
      triggerState: {
        schedule: null,
        recordEvents: [{ tableId: frame.catalog.tables[0]!.id, event: "updated", state: "active", hasFilter: true }],
      },
    },
    liveCursor: null,
  };
};
