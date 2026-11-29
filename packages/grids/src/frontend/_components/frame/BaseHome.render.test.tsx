import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { PublicTable } from "../../../api/public-dto";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import type { HomeActivity } from "./base-activity-model";
import "../ssr-test-plugin";

const { default: BaseHome } = await import("./BaseHome.island.tsx");
const { resourcesQuery } = await import("./resources-query");
const { LocaleProvider } = await import("@k2b/ui");

const table = (id: string, name: string): PublicTable => ({
  id,
  baseId: "BASE01",
  name,
  description: null,
  icon: null,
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

const fixture = (
  options: {
    edit?: boolean;
    groups?: boolean;
    route?: "overview" | "empty";
    tables?: PublicTable[];
    sign?: { icon: string; color: string };
    workflows?: boolean;
  } = {},
) => {
  const tables = options.tables ?? [table("TABLE1", "Loans"), table("TABLE2", "Devices")];
  const state = {
    kind: "ok",
    base: {
      id: "BASE01",
      name: "Inventory",
      description: "Team workspace",
      documentDefaults: {},
      createdBy: null,
      deletedAt: null,
      createdAt: "2026-09-09T00:00:00Z",
      updatedAt: "2026-09-09T00:00:00Z",
      ...options.sign,
    },
    title: [{ title: "Inventory" }],
    rememberPath: "/app/grids/BASE01",
    adminModeRequested: options.edit ?? false,
    editModeToggleHref: options.edit ? "/app/grids/BASE01" : "/app/grids/BASE01?edit=true",
    canManageBase: true,
    canCreateTables: true,
    canUseEditMode: true,
    canUseQueryWorkspace: true,
    liveCursor: null,
    navigation: {
      revision: 1,
      groups: options.groups ? [{ id: "GROUP1", name: "Loan desk", entries: [{ type: "table", id: "TABLE1" }] }] : [],
    },
    route: { kind: options.route ?? "overview" },
    catalog: {
      customApps: [],
      workflows: options.workflows ? [{ id: "FLOW01", name: "Send invoice", enabled: true }] : [],
      workflowLaunchers: [],
      workflowLevels: {},
      tables,
      tableLevels: Object.fromEntries(tables.map((each) => [each.id, "admin"])),
      fieldsByTable: {},
      viewsByTable: tables.some((each) => each.id === "TABLE1")
        ? { TABLE1: [{ id: "VIEW01", tableId: "TABLE1", name: "Open loans", icon: null, updatedAt: "2026-11-20T14:30:00.000Z" }] }
        : {},
      formsByTable: {},
      documentTemplatesByTable: {},
      documentTemplateLevels: {},
      sidebarForms: [],
      sidebarDocumentTemplates: options.workflows ? [{ template: { id: "DOC001", name: "Invoice" }, table: tables[0] }] : [],
      recordCounts: Object.fromEntries(tables.map((each, index) => [each.id, index === 1 ? 1_284 : 12])),
    },
  } as unknown as PublicOkWorkspaceState;
  return state;
};

const renderHome = (
  options: Parameters<typeof fixture>[0] & {
    address?: string;
    locale?: string;
    tab?: "groups" | "resources";
    activity?: HomeActivity;
  } = {},
) => {
  const locale = options.locale ?? "en";
  return renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(BaseHome, {
          state: fixture(options),
          query: resourcesQuery(locale).parse(options.address ?? "").state,
          tab: options.tab ?? "resources",
          activity: options.activity,
          // a Saturday, as the server rendered it: "since Monday" counts six days, whatever day the test runs
          now: "2026-11-28T10:00:00.000Z",
        });
      },
    }),
  );
};

const activity: HomeActivity = {
  total: 1_654,
  points: [3, 5, 4, 6, 1, 0, 7, 9, 6, 8, 5, 1, 0, 23],
  tables: { TABLE2: { total: 1_284, points: [2, 4, 3, 5, 1, 0, 6, 8, 5, 7, 4, 1, 0, 20] } },
  pendingFinalizations: 3,
  failedRuns24h: 2,
  last: { TABLE2: { updatedAt: "2026-11-28T09:48:00.000Z", person: { name: "Jonas Kern" } } },
  recent: [
    {
      tableId: "TABLE2",
      recordShortId: "REC001",
      title: "Kitchen front oak",
      updatedAt: "2026-11-28T09:48:00.000Z",
      person: { name: "Mira Solberg" },
    },
    { tableId: "TABLE2", recordShortId: "REC002", title: null, updatedAt: "2026-11-28T08:00:00.000Z", person: null },
  ],
};

describe("Grids base home on v2 (mockup w4-grids-home v3, p-home)", () => {
  test("says what is stuck as sentences with a way out, each place with its entries and new ones, and who changed what last", () => {
    const html = renderHome({ activity });
    // what is stuck: errors before what waits, each one sentence; no chart, no figure of its own
    expect(html).toContain('<b>2 runs failed</b><span class="gp-rest"> in the last 24 hours</span>');
    expect(html).toContain('href="/app/grids/BASE01/workflows"');
    expect(html).toContain("<b>3 records wait for their finalization</b>");
    expect(html.indexOf("runs failed")).toBeLessThan(html.indexOf("wait for their finalization"));
    expect(html).not.toContain('data-k2-part="Spark"');
    // the places: one table, the table's entries from the catalog and its new records since Monday (now is a
    // Saturday: the last six days of its series, 5 + 7 + 4 + 1 + 0 + 20 = 37), who changed it last and when
    expect(html).toContain('<table class="gp-tbl" aria-label="Places of this base">');
    expect(html).toContain(">1,284<");
    expect(html).toMatch(/<span class="gp-new ?"><span class="gp-plus" aria-hidden="true">\+<\/span>37<\/span>/);
    expect(html).toContain("Entries");
    expect(html).toContain("New since Mon.");
    expect(html).toContain("Jonas Kern");
    expect(html).toContain("12 minutes ago");
    // the last changes as sentences: a person, a change without a person, the record's table
    expect(html).toContain("Recently changed");
    expect(html).toContain("Kitchen front oak");
    expect(html).toContain("Record REC002");
    expect(html).toContain('href="/app/grids/BASE01/table/TABLE2?record=REC001"');
  });

  test("writes large exception counts with the locale's separators", () => {
    const html = renderHome({ activity: { ...activity, pendingFinalizations: 1_204, failedRuns24h: 1_087 } });
    expect(html).toContain("1,204 records wait for their finalization");
    expect(html).toContain("1,087 runs failed");
  });

  test("nothing stuck and nothing changed: no sentence and no column of changes", () => {
    const html = renderHome({
      activity: { ...activity, total: 0, tables: {}, pendingFinalizations: 0, failedRuns24h: 0, recent: [], last: {} },
    });
    expect(html).not.toContain("gp-attn");
    expect(html).not.toContain("Recently changed");
    // a table without its series of new records says so with a dash, not a 0
    expect(html).toContain('<td class="gp-num gp-none">–</td>');
  });

  test("says nothing of activity it was not given", () => {
    const html = renderHome();
    expect(html).not.toContain("gp-attn");
    expect(html).not.toContain("Recently changed");
  });

  test("lists what the base holds by kind with the base's places in the sidebar", () => {
    const html = renderHome();
    expect(html).toContain('data-k2-part="Workspace"');
    expect(html).toContain('data-k2-part="Nav"');
    // sidebar: the base with its overview, the places, "Analysis" with the queries; no foot (edit mode and settings
    // stand in the base's "…"), and the search of Grids at its top
    expect(html).toContain("Overview");
    expect(html).toContain('href="/app/grids/BASE01/query"');
    expect(html).toContain(">Analysis<");
    expect(html).not.toContain("k2-nav-foot");
    expect(html).toContain('aria-label="Search Grids"');
    // the head is the base's own tinted block: its sign (the Grids sign in the app's colour without one of its own),
    // its name and one line of what it holds; no v2 head bar, no search in it
    expect(html).not.toContain('data-k2-part="RecordHead"');
    expect(html).toMatch(/<div class="gp-ohead"><div class="gp-orow"><span class="gp-mark gp-m40"( style="")?><i class="ti ti-database/);
    expect(html).toContain("<h1>Inventory</h1>");
    expect(html).toContain("2 tables · 1 query");
    expect(html).not.toContain('type="search"');
    // the places: one table in the Canvas, a group row per kind, every row opens its page
    expect(html).toContain('data-k2-part="Canvas"');
    expect(html).toContain('<th scope="rowgroup" colspan="5"><b>Tables</b>2</th>');
    expect(html).toContain('class="gp-open" href="/app/grids/BASE01/table/TABLE2"');
    expect(html).toContain("Open loans");
    expect(html).toContain("View · Loans");
    // outside edit mode nothing is created from here; nothing loads on the first picture
    expect(html).not.toContain(">New<");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("narrows the entries by kind and search from the address", () => {
    const html = renderHome({ address: "type=view&q=open" });
    expect(html).toContain("Open loans");
    expect(html).not.toContain('class="gp-open" href="/app/grids/BASE01/table/TABLE2"');
    const none = renderHome({ address: "q=zzz" });
    expect(none).toContain("Nothing in this base matches.");
    expect(none).toContain("Show everything");
  });

  test("stands the places in the base's own groups, and offers the order by kind in the head", () => {
    const html = renderHome({ groups: true, tab: "groups" });
    expect(html).not.toContain('data-k2-part="Tabs"');
    expect(html).toContain("<b>Loan desk</b>1");
    // how the places stand, edit mode and the settings: in the head's "…"
    expect(html).toContain('aria-label="More"');
  });

  test("edit mode keeps edit in every link and offers New at the top of the sidebar, named for the base", () => {
    const html = renderHome({ edit: true });
    expect(html).toContain('href="/app/grids/BASE01/table/TABLE1?edit=true"');
    expect(html).toContain('aria-label="New in Inventory"');
    // the base's own sign where it has one: its icon on its colour
    const own = renderHome({ edit: true, sign: { icon: "ti ti-tool", color: "#c2410c" } });
    expect(own).toMatch(/<span class="gp-mark gp-m40" style="--c: ?#c2410c;?"><i class="ti ti-tool/);
  });

  test("Analysis sums up the queries, the documents and each workflow with what the server read", () => {
    const html = renderHome({
      tab: "groups",
      groups: true,
      workflows: true,
      activity: {
        ...activity,
        failedRuns24h: 4,
        workflows: { FLOW01: { failed24h: 4, lastRunAt: "2026-11-28T09:55:00.000Z" } },
        documents: {
          total: 214,
          sinceMonday: 11,
          last: { createdAt: "2026-11-28T09:12:00.000Z", person: null, workflow: "Send invoice" },
        },
      },
    });
    const analysis = html.slice(html.indexOf('data-group="analysis"'));
    expect(analysis).toContain("<b>Analysis</b>3");
    // queries: how many are saved and when the newest changed (who is not kept)
    expect(analysis).toContain("1 saved");
    // documents: how many, new since Monday, and the workflow that made the newest
    expect(analysis).toContain(">214<");
    expect(analysis).toMatch(/<span class="gp-plus" aria-hidden="true">\+<\/span>11<\/span>/);
    expect(analysis).toContain("Send invoice · 48 minutes ago");
    // each workflow: its failed runs in red and its newest run
    expect(analysis).toContain('<span class="gp-bad">4 failed</span> · Workflow');
    expect(analysis).toContain("Run · 5 minutes ago");
    // one failing workflow is named in the head, and its runs are the way out
    expect(html).toContain("4 runs of “Send invoice” failed");
    expect(html).toContain('href="/app/grids/BASE01/workflows/FLOW01"');
    // a row of Analysis without a value leaves its cell empty: no dashes
    expect(analysis).not.toContain(">–<");
  });

  test("a new base says what a table is for and how to make one", () => {
    const html = renderHome({ route: "empty", tables: [] });
    expect(html).toContain("No table yet");
    expect(html).toContain("No tables yet. Turn on Edit mode to create one.");
    const editing = renderHome({ route: "empty", tables: [], edit: true });
    expect(editing).toContain("A table holds your entries. Start with an empty one.");
    expect(editing).toContain(">Table<");
  });

  test("German copy", () => {
    const html = renderHome({ locale: "de", activity });
    expect(html).toContain("Übersicht");
    expect(html).toContain("Tabellen");
    expect(html).toContain("Neu seit Mo.");
    expect(html).toContain('<b>2 Läufe fehlgeschlagen</b><span class="gp-rest"> in den letzten 24 Stunden</span>');
    expect(html).toContain("hat");
    expect(html).toContain("1.284");
  });
});
