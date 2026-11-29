import type { PublicDslQueryPreviewResponse } from "../../../api/gql-public";
import type { PublicField, PublicTable, PublicView } from "../../../api/public-dto";
import { baseHomeFixture, FIXTURE_REVISION, type FixtureVariant } from "../frame/frame.browser-fixture";
import type { NavigationState } from "../workspace/navigation-catalog";
import type { QueryScreenProps } from "./QueryScreen";

// The query of the fixture base "Werkstatt", in the mockup's world (cloud-dev/w4-grids-rest v3, p-query): the orders
// and their fitters, revenue by fitter as the saved query. Invented data; plain, worst and huge (1,000 rows or groups).

const ORDERS: PublicTable = {
  id: "T1",
  baseId: "Bas001",
  name: "Aufträge",
  description: null,
  icon: "ti ti-clipboard-list",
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
};

const field = (id: string, name: string, type: string, config: Record<string, unknown> = {}, position = 0): PublicField => ({
  id,
  tableId: ORDERS.id,
  name,
  description: null,
  icon: null,
  type,
  required: false,
  presentable: position === 0,
  hideInTable: false,
  position,
  indexed: false,
  uniqueConstraint: false,
  defaultValue: null,
  config,
  createdAt: "2026-09-09T00:00:00Z",
  updatedAt: "2026-09-09T00:00:00Z",
  deletedAt: null,
});

export const QUERY_FIELDS: PublicField[] = [
  field("F1", "Auftrag", "text", {}, 0),
  field("F2", "Kunde", "text", {}, 1),
  field("F3", "Status", "text", {}, 2),
  field("F4", "Betrag", "number", { unit: "EUR", decimalPlaces: 2 }, 3),
  field("F5", "Fällig", "date", {}, 4),
];

const CUSTOMERS = ["Bäckerei Lindqvist", "Hofmann Bau", "Praxis Dr. Ahmadi", "Stadtwerke Nord", "Café Morgenrot"];
const STATES = ["Offen", "In Arbeit", "Wartet auf Teile", "Fertig"];
const WORST_ORDERS = [
  "Wartungsprotokolle-der-Hebebühnen-und-Druckluftanlagen-im-Werk-Süd-2026",
  "X",
  "物流センター東京",
  "🚚 Spedition 💥",
];

const rowsTotal = (variant: FixtureVariant) => (variant === "huge" ? 1000 : variant === "worst" ? 4 : 10);

/** The rows a query over the orders returns: a page of up to 100 of all of them, from `start` on. */
export const queryRowsFixture = (variant: FixtureVariant, start = 0): PublicDslQueryPreviewResponse => {
  const total = rowsTotal(variant);
  const size = Math.min(100, total - start);
  return {
    ok: true,
    mode: "rows",
    limit: 100,
    columns: QUERY_FIELDS.map((each) => ({
      key: each.id,
      label: each.name,
      type: each.type,
      sqlType: "text",
      tableId: ORDERS.id,
      fieldId: each.id,
    })),
    rows: Array.from({ length: size }, (_, offset) => {
      const index = start + offset;
      return {
        recordId: `R${index + 1}`,
        values: {
          F1: variant === "worst" ? WORST_ORDERS[index] : `Auftrag ${1180 + index}`,
          F2: CUSTOMERS[index % CUSTOMERS.length],
          F3: STATES[index % STATES.length],
          F4: variant === "worst" && index === 0 ? 987_654_321.99 : 120 + ((index * 37) % 900),
          F5: `2026-11-${String(1 + (index % 28)).padStart(2, "0")}`,
        },
      };
    }),
    truncated: start + size < total,
    page: { size: 100, start, returned: size, nextCursor: start + size < total ? `cursor-${start + size}` : null },
  };
};

/** The saved query open in the tests: revenue by fitter, the mockup's "Umsatz je Monteur". */
export const SAVED_QUERY_SOURCE = [
  "from table Aufträge",
  "where Status != 'Abgeholt'",
  "group by Monteur",
  "aggregate count() as Aufträge, count() as Überfällig, sum(Betrag) as Umsatz",
  "sort Umsatz desc",
].join("\n");

const queryViews = (variant: FixtureVariant): PublicView[] =>
  (
    [
      { id: "V1", name: "Offene Aufträge", source: "from table Aufträge\ngroup by Status\naggregate count() as Aufträge" },
      {
        id: "V9",
        name: variant === "worst" ? "Umsatz-je-Monteur-nach-Kundengruppe-und-Region-2026" : "Umsatz je Monteur",
        source: SAVED_QUERY_SOURCE,
      },
      { id: "V7", name: "Teile unter Bestand", source: "from table Ersatzteile\ngroup by Lager\naggregate count() as Teile" },
    ] as const
  ).map((view) => ({
    id: view.id,
    tableId: ORDERS.id,
    name: view.name,
    description: null,
    icon: null,
    source: view.source,
    ui: {},
    displayConfig: null,
    shared: true,
    createdBy: null,
    position: 0,
    createdAt: "2026-09-09T00:00:00Z",
    updatedAt: "2026-09-09T00:00:00Z",
    deletedAt: null,
  })) as unknown as PublicView[];

/** Fitters of the workshop with their orders; the last group belongs to no one. */
const FITTERS = [
  { name: "Jonas Kern", orders: 9, late: 2, revenue: 1486.2 },
  { name: "Sami Yilmaz", orders: 6, late: 0, revenue: 1052.9 },
  { name: "Felix Thal", orders: 5, late: 1, revenue: 794.3 },
  { name: null, orders: 2, late: 0, revenue: 270 },
];
const WORST_FITTERS = [
  { name: "Maximiliane-Theresa von Hohenstein-Wartenberg-Schönfeld", orders: 987_654, late: 12_345, revenue: 987_654_321.99 },
  { name: "X", orders: 1, late: 0, revenue: 0.01 },
  { name: "山田 太郎", orders: 3, late: 3, revenue: 120 },
  { name: null, orders: 0, late: 0, revenue: 0 },
];

/** The saved query's result as the server renders it: one group per fitter, or 100 a page of 1,000 (huge). */
export const savedQueryResultFixture = (variant: FixtureVariant, start = 0): PublicDslQueryPreviewResponse => {
  const all =
    variant === "huge"
      ? Array.from({ length: 1000 }, (_, index) => ({
          name: `Monteur ${index + 1}`,
          orders: 1 + (index % 9),
          late: index % 3,
          revenue: 100 + index,
        }))
      : variant === "worst"
        ? WORST_FITTERS
        : FITTERS;
  const page = all.slice(start, start + 100);
  const next = start + page.length < all.length ? `cursor-${start + page.length}` : null;
  return {
    ok: true,
    mode: "groups",
    limit: 100,
    columns: [
      { key: "monteur", label: "Monteur", type: "principal", sqlType: "text", tableId: ORDERS.id },
      { key: "auftraege", label: "Aufträge", type: "aggregate", sqlType: "integer", aggregate: "count" },
      { key: "ueberfaellig", label: "Überfällig", type: "aggregate", sqlType: "integer", aggregate: "count" },
      { key: "umsatz", label: "Umsatz", type: "aggregate", sqlType: "numeric", aggregate: "sum", fieldId: "F4" },
    ],
    rows: page.map((fitter) => ({
      values: { monteur: fitter.name ? [fitter.name] : null, auftraege: fitter.orders, ueberfaellig: fitter.late, umsatz: fitter.revenue },
    })),
    truncated: next !== null,
    page: { size: 100, start, returned: page.length, nextCursor: next },
  };
};

/** A run that fails at its third line: a field the source names is not in the table. */
export const FAILED_RUN: PublicDslQueryPreviewResponse = {
  ok: false,
  diagnostics: [{ code: "gql.resolution", line: 3, column: 10, length: 7, message: "„Montuer“ gibt es in Aufträge nicht." }],
};

const queryFrame = (variant: FixtureVariant): NavigationState => {
  // the frame of 1,000 tables is the base home's stress (its sidebar, a known Nav gap); here 1,000 rows or groups are
  const frame = baseHomeFixture(variant === "huge" ? "plain" : variant, { edit: false, groups: false });
  const tables = [ORDERS, ...frame.catalog.tables.slice(1)];
  return { ...frame, catalog: { ...frame.catalog, tables }, route: { kind: "query", activeKey: "query" } };
};

const common = (variant: FixtureVariant) => {
  const frame = queryFrame(variant);
  const views = queryViews(variant);
  return {
    frame,
    revision: FIXTURE_REVISION,
    baseId: "Bas001",
    baseName: frame.base.name,
    savedQueries: views.map((view) => ({ id: view.id, tableId: view.tableId, name: view.name })),
    tables: frame.catalog.tables,
    fieldsByTable: { [ORDERS.id]: QUERY_FIELDS },
    viewsByTable: { [ORDERS.id]: views },
  };
};

/** The query of the base (`/query`): the address's `q` stands in the editor, its first page of rows under it. */
export const queryFixture = (variant: FixtureVariant, params: URLSearchParams): QueryScreenProps => {
  const query = params.get("q") ?? "";
  return {
    ...common(variant),
    initialQuery: query,
    initialCursor: null,
    initialPreview: query ? queryRowsFixture(variant) : null,
    queryPath: "/app/grids/Bas001/query",
  };
};

/** The saved query "Umsatz je Monteur" open at its view address; a changed text comes from the address's `q`. */
export const savedQueryFixture = (variant: FixtureVariant, params: URLSearchParams): QueryScreenProps => {
  const shared = common(variant);
  const view = shared.viewsByTable[ORDERS.id]![1]!;
  return {
    ...shared,
    saved: { table: ORDERS, view, canEdit: true },
    initialQuery: params.get("q") ?? view.source,
    initialCursor: null,
    // `failed`: the saved query's source no longer runs (a field was renamed), as the server found when it rendered
    initialPreview: params.has("failed") ? FAILED_RUN : savedQueryResultFixture(variant),
    queryPath: "/app/grids/Bas001/table/T1/view/V9",
  };
};
