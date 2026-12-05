import type { CapabilityResourceColor } from "@k2b/cloud/contracts";
import type { Page as Tab } from "playwright";
import { GridsBase, type Row } from "../../../engine/base";
import { MemoryHost } from "../../../engine/memory-store";
import type { BaseSchema } from "../../../engine/model";
import { PAGE_MAX, type PageQuery, tablePage } from "../../../engine/page";
import { GridsDbError } from "../../../engine/store";
import { FIXTURE_NOW } from "../_harness/lane-b.browser-page";
import type { Base } from "../model";
import { viewTable } from "../record-values";
import { pageQueryOf, tableQuery } from "../table/query";
import { boardOf, COLUMN_CARDS } from "../views/board";
import { viewMessages } from "../views/messages";
import type { ViewScreenProps } from "../views/ViewScreen";
import type { V2Display } from "../views/view-model";
import { tileOf } from "../views/view-records";

/**
 * The boards of mockup `cloud/grids-v2-templates-board` v5 in a real Grids engine on SQLite in process: "Projekte ›
 * Aufgaben" in columns of Status (part 3) and "Vertrieb › Deals" in columns of Phase with the sum of their value, where a
 * rule refuses a won deal without a closing day (part 4). The test stands in for the server: it renders the view's props
 * as `views/page.tsx` does and answers the records API from the same base. Invented data; no real person or company.
 */

export const STATUS = ["Offen", "In Arbeit", "Prüfung", "Erledigt", "Blockiert"];
export const PHASES = [
  "Neu",
  "Qualifiziert",
  "Angebot verschickt, wartet auf Rückmeldung des Einkaufs",
  "Verhandlung",
  "Gewonnen",
  "Verloren",
  "Pausiert",
];
export const WON_NEEDS_A_DAY = "Ein gewonnener Deal braucht ein Abschlussdatum.";

const schema = (table: "aufgaben" | "deals"): BaseSchema => ({
  version: 1,
  tables: [
    table === "aufgaben"
      ? {
          name: "aufgaben",
          label: "Aufgaben",
          record: "Aufgabe",
          fields: [
            { name: "titel", label: "Titel", type: "text", required: true, maxLength: 200 },
            // the mockup's dots: open plain (grey), in work blue, in review amber, done emerald, blocked red
            {
              name: "status",
              label: "Status",
              type: "select",
              options: STATUS,
              // pairs: an object key stays ASCII (the ascii-identifiers rule)
              colors: Object.fromEntries<CapabilityResourceColor>([
                ["In Arbeit", "blue"],
                ["Prüfung", "amber"],
                ["Erledigt", "emerald"],
                ["Blockiert", "red"],
              ]),
            },
            { name: "faellig", label: "Fällig", type: "date" },
            { name: "projekt", label: "Projekt", type: "text", maxLength: 200 },
            { name: "zustaendig", label: "Zuständig", type: "person" },
          ],
          rules: { search: ["titel"] },
        }
      : {
          name: "deals",
          label: "Deals",
          record: "Deal",
          fields: [
            { name: "titel", label: "Titel", type: "text", required: true, maxLength: 200 },
            // the mockup's dots: new and paused plain (grey), then blue, violet, amber, emerald and red
            {
              name: "phase",
              label: "Phase",
              type: "select",
              options: PHASES,
              colors: {
                Qualifiziert: "blue",
                "Angebot verschickt, wartet auf Rückmeldung des Einkaufs": "violet",
                Verhandlung: "amber",
                Gewonnen: "emerald",
                Verloren: "red",
              },
            },
            { name: "wert", label: "Wert", type: "money", currency: "EUR" },
            { name: "firma", label: "Firma", type: "text", maxLength: 200 },
            { name: "betreuer", label: "Betreuer", type: "person" },
            { name: "abschluss", label: "Abschluss", type: "date" },
          ],
          rules: {
            search: ["titel"],
            checks: [
              {
                name: "gewonnen_mit_abschluss",
                when: {
                  op: "or",
                  args: [
                    { op: "ne", args: [{ ref: "phase" }, { text: "Gewonnen" }] },
                    { op: "not", arg: { op: "empty", ref: "abschluss" } },
                  ],
                },
                message: WON_NEEDS_A_DAY,
              },
            ],
          },
        },
  ],
});

export const BOARD_PEOPLE: Record<string, { name: string }> = {
  "account:ak": { name: "Anja Krüger" },
  "account:mb": { name: "Mats Berg" },
  "account:tl": { name: "Tom Lenz" },
  "account:js": { name: "Jana Sommer" },
};
const anja = { id: "account:ak" };

export const BOARD_BASES: Record<"aufgaben" | "deals", Base> = {
  aufgaben: {
    id: "projekte",
    name: "Website-Relaunch",
    icon: "layout-kanban",
    color: "#7c3aed",
    groups: [
      {
        label: "",
        places: [
          { id: "projekte", name: "Projekte", icon: "table", count: 3 },
          { id: "aufgaben", name: "Aufgaben", icon: "table", count: 44 },
          { id: "abhaengigkeiten", name: "Abhängigkeiten", icon: "table", count: 18 },
        ],
      },
    ],
    pages: [],
  },
  deals: {
    id: "vertrieb",
    name: "Vertrieb",
    icon: "address-book",
    color: "#e11d48",
    groups: [
      {
        label: "",
        places: [
          { id: "firmen", name: "Firmen", icon: "table", count: 86 },
          { id: "kontakte", name: "Kontakte", icon: "table", count: 214 },
          { id: "deals", name: "Deals", icon: "table", count: 45 },
          { id: "aktivitaeten", name: "Aktivitäten", icon: "table", count: 612 },
        ],
      },
    ],
    pages: [],
  },
};

export const BOARD_DISPLAY: Record<"aufgaben" | "deals", V2Display> = {
  aufgaben: {
    title: "titel",
    facts: ["status", "faellig"],
    tiles: { picture: null, fields: ["faellig", "projekt", "zustaendig"], choice: null, sum: null },
    calendar: { start: "faellig", end: null, color: "status" },
  },
  deals: {
    title: "titel",
    facts: ["phase", "wert"],
    tiles: { picture: null, fields: ["wert", "firma", "betreuer"], choice: null, sum: "wert" },
    calendar: { start: "abschluss", end: null, color: "phase" },
  },
};

/** The saved board of each table: its columns and order, as a view's query keeps them. */
export const BOARD_QUERY = { aufgaben: "group=status&sort=faellig.asc", deals: "group=phase&sort=wert.desc" };

const TASKS: [string, string, string, string, string | null][] = [
  ["Lastenheft für das Kundenportal mit dem Vertrieb abstimmen", "Offen", "2026-12-12", "Kundenportal", "account:ak"],
  ["Hosting-Angebote vergleichen", "Offen", "2026-12-15", "Website-Relaunch", null],
  ["Texte für die Startseite schreiben", "Offen", "2026-12-18", "Website-Relaunch", "account:mb"],
  ["Bildrechte der Teamfotos klären", "Offen", "2026-12-19", "Website-Relaunch", "account:js"],
  ["Navigation umbauen", "In Arbeit", "2026-12-09", "Website-Relaunch", "account:tl"],
  ["Kontaktformular an „Kontakte und Deals“ anbinden", "In Arbeit", "2026-12-10", "Kundenportal", "account:ak"],
  ["Logo-Varianten für dunkle Flächen", "In Arbeit", "2026-12-11", "Website-Relaunch", "account:mb"],
  ["Suchfunktion für Artikel", "In Arbeit", "2026-12-16", "Kundenportal", null],
  ["Newsletter-Anmeldung testen", "In Arbeit", "2026-12-17", "Website-Relaunch", "account:js"],
  ["Impressum und Datenschutz übernehmen", "Prüfung", "2026-12-05", "Website-Relaunch", "account:js"],
  ["Ladezeit der Startseite unter 2 s", "Prüfung", "2026-12-06", "Website-Relaunch", "account:tl"],
  ["Barrierefreiheit der Startseite prüfen", "Prüfung", "2026-12-08", "Website-Relaunch", "account:ak"],
  ["Kick-off mit der Agentur", "Erledigt", "2026-11-18", "Website-Relaunch", "account:ak"],
  ["Domain zum neuen Anbieter umziehen", "Erledigt", "2026-11-22", "Website-Relaunch", "account:tl"],
  ["Styleguide übernehmen", "Erledigt", "2026-11-25", "Kundenportal", "account:mb"],
];
const PEOPLE_IDS = Object.keys(BOARD_PEOPLE);
const pad = (n: number) => String(n).padStart(2, "0");

/** The tasks: the mockup's, then more open and done ones up to 12 open, 5 in work, 3 in review and 24 done. */
const tasks = (): Row[] => {
  const rows: Row[] = TASKS.map(([titel, status, faellig, projekt, zustaendig]) => ({ titel, status, faellig, projekt, zustaendig }));
  for (let n = 0; n < 8; n++)
    rows.push({
      titel: `Seite ${n + 1} des Kundenportals gestalten`,
      status: "Offen",
      faellig: `2026-12-${pad(20 + n)}`,
      projekt: "Kundenportal",
      zustaendig: PEOPLE_IDS[n % 4]!,
    });
  for (let n = 0; n < 21; n++)
    rows.push({
      titel: `Altes Formular ${n + 1} entfernen`,
      status: "Erledigt",
      faellig: `2026-11-${pad(26 + (n % 5))}`,
      projekt: "Website-Relaunch",
      zustaendig: PEOPLE_IDS[n % 4]!,
    });
  return rows;
};

const FIRMS = [
  "Café Lindgrün",
  "Stadtwerke Nord",
  "Radhaus Meyer",
  "Pflegedienst Sonnenhof",
  "Bäckerei Kranz",
  "Tischlerei Holm",
  "Kanzlei Weber & Partner",
  "Hotel Seeblick",
];
/** The deals: 8 new, 6 qualified, 5 offered, 3 in negotiation, 14 won, 9 lost, none paused; values in cents. */
const deals = (): Row[] => {
  const counts = [8, 6, 5, 3, 14, 9, 0];
  const rows: Row[] = [
    { titel: "Kassensystem für drei Filialen", phase: "Neu", wert: 480_000, firma: "Café Lindgrün", betreuer: "account:ak" },
    { titel: "Wartungsvertrag 2027", phase: "Neu", wert: 360_000, firma: "Stadtwerke Nord", betreuer: null },
    {
      titel: "Online-Shop mit Warenwirtschaft verbinden",
      phase: "Qualifiziert",
      wert: 950_000,
      firma: "Radhaus Meyer",
      betreuer: "account:mb",
    },
    {
      titel: "Schulung für 40 Mitarbeitende",
      phase: "Qualifiziert",
      wert: 620_000,
      firma: "Pflegedienst Sonnenhof",
      betreuer: "account:ak",
    },
    { titel: "Umbau Filiale Süd", phase: "Verhandlung", wert: 1_840_000, firma: "Bäckerei Kranz", betreuer: "account:tl" },
  ];
  counts.forEach((count, index) => {
    const phase = PHASES[index]!;
    for (let n = rows.filter((row) => row.phase === phase).length; n < count; n++)
      rows.push({
        titel: `${["Beratung", "Lizenzen", "Einrichtung", "Support"][n % 4]} ${FIRMS[(n + index) % FIRMS.length]}`,
        phase,
        wert: 50_000 * ((n * 7 + index * 3) % 11) + 120_000,
        firma: FIRMS[(n + index) % FIRMS.length]!,
        betreuer: n % 5 === 4 ? null : PEOPLE_IDS[(n + index) % 4]!,
        ...(phase === "Gewonnen" ? { abschluss: `2026-11-${pad(1 + n)}` } : {}),
      });
  });
  return rows;
};

/** A fresh base with the table's records, in the order above (the first has id 1). */
export async function boardEngine(table: "aufgaben" | "deals") {
  const engine = await GridsBase.create(new MemoryHost(), BOARD_BASES[table].id, schema(table), () => "2026-12-01T08:00:00.000Z");
  for (const row of table === "aufgaben" ? tasks() : deals()) await engine.insert(anja, table, row);
  return engine;
}

/**
 * The board's props for an address, as `views/page.tsx` renders them (`viewScreen` for tiles grouped by a choice).
 * `live` in the address: the page follows the base from cursor 0; `readonly`: the person may read, not write.
 */
export async function boardProps(engine: GridsBase, table: "aufgaben" | "deals", search: string): Promise<ViewScreenProps> {
  const t = engine.schema.tables.find((entry) => entry.name === table)!;
  const shown = viewTable(t, engine.schema.tables, engine.schema.version, true);
  const list = tableQuery(BOARD_BASES[table].id, shown, "de", {}, { search: false, groups: "choices" });
  const params = new URLSearchParams(search);
  const live = params.has("live");
  const writable = !params.has("readonly");
  for (const name of ["screen", "variant", "live", "readonly"]) params.delete(name);
  const state = list.parse(params.size ? params : BOARD_QUERY[table]).state;
  const listed = pageQueryOf(shown, state);
  const display = BOARD_DISPLAY[table];
  const base = BOARD_BASES[table];
  const common = {
    base,
    table: t,
    shown,
    display,
    views: [
      { id: "1", name: table === "aufgaben" ? "Board" : "Pipeline", kind: "tiles" as const },
      { id: "2", name: table === "aufgaben" ? "Liste" : "Alle Deals", kind: "table" as const },
    ],
    view: "1",
    viewQuery: BOARD_QUERY[table],
    query: list.serialize({ ...state, view: "1" }).toString(),
    kind: "tiles" as const,
    writable,
    ...(live ? { liveCursor: "0" } : {}),
  };
  const context = { baseId: base.id, table: t, display, locale: "de", titles: {}, people: BOARD_PEOPLE };
  if (!listed.group) {
    const page = await tablePage(engine, table, { ...listed, limit: 48 });
    return {
      ...common,
      tiles: { records: page.rows.map((row) => tileOf(row, context)), matching: page.matching, total: page.total, size: 48 },
    };
  }
  const query: PageQuery & { group: string } = { ...listed, group: listed.group, perGroup: COLUMN_CARDS, limit: PAGE_MAX };
  const page = await tablePage(engine, table, query);
  const { t: words } = viewMessages.resolve(["de"]);
  // the year of the page's pinned clock, as the island's own reads see it
  const board = boardOf(page, context, query, {
    without: (field) => words.without({ field }),
    year: new Date(FIXTURE_NOW).getUTCFullYear(),
  });
  return {
    ...common,
    views: common.views.map((view, index) => (index === 0 ? { ...view, count: page.matching } : view)),
    board: { board, matching: page.matching, total: page.total },
  };
}

/**
 * Serves the board to a page in the test: `/__grids-board?<address's search>` with the view's props for the harness,
 * and the records API of the base (a page of records, a change of one). Every change the page sends is kept in `calls`;
 * `before` runs before the base answers one (a test changes the record there as someone else); `hold` may hold a read
 * of records until the test lets it go (an answer that comes late), which then answers only if the page still waits.
 */
export async function serveBoard(
  tab: Tab,
  engine: GridsBase,
  table: "aufgaben" | "deals",
  calls: { path: string; body: unknown }[] = [],
  before?: () => Promise<void>,
  hold?: (query: PageQuery) => Promise<void> | undefined,
) {
  const reads: PageQuery[] = [];
  await tab.route("**/__grids-board**", async (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: await boardProps(engine, table, url.search) });
  });
  await tab.route(`**/api/grids/v2/bases/${BOARD_BASES[table].id}/tables/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const [name = "", , record] = url.pathname.split("/").slice(7);
    const body = request.postData() ? (JSON.parse(request.postData()!) as Record<string, unknown>) : {};
    try {
      if (request.method() === "POST" && record === "query") {
        reads.push(body as PageQuery);
        const held = hold?.(body as PageQuery);
        if (held) {
          await held;
          const json = { ...(await tablePage(engine, name, body as PageQuery)), people: BOARD_PEOPLE };
          // a read the page stopped meanwhile has no one to answer
          return route.fulfill({ json }).catch(() => undefined);
        }
        return route.fulfill({ json: { ...(await tablePage(engine, name, body as PageQuery)), people: BOARD_PEOPLE } });
      }
      if (request.method() === "PATCH") {
        calls.push({ path: url.pathname, body });
        await before?.();
        await engine.update(anja, name, Number(record), (body.values ?? {}) as Row, { expectRevision: Number(body.revision) });
        return route.fulfill({ json: { record: await engine.get(name, Number(record)) } });
      }
    } catch (error) {
      if (error instanceof GridsDbError)
        return route.fulfill({
          status: error.code === "changed" ? 409 : 400,
          // as the records API (v2/records.ts `refused`): a rule's refusal carries the rule's own words
          json: {
            code: error.code === "changed" ? "RECORD_CHANGED" : error.code.toUpperCase(),
            message: schema(table).tables[0]?.rules.checks?.find((rule) => rule.name === error.details?.rule)?.message || error.message,
          },
        });
      throw error;
    }
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  return { reads };
}

/** Changes a record as someone else would, in between: its revision moves on. */
export const changeElsewhere = (engine: GridsBase, table: string, id: number, values: Row) =>
  engine.update({ id: "account:mb" }, table, id, values);
