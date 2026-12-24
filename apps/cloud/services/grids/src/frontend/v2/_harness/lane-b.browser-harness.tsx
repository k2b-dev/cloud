import { installPageSwap } from "@k2b/ssr/nav";
import { LocaleProvider } from "@k2b/ui";
import { Button, Empty, Illustration, ListOrder, Pane } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { DISPLAY_CONFIGS, DISPLAY_SETTINGS, PREVIEW_RECORDS } from "../_fixtures/display";
import { ERSATZTEILE, ersatzteileQuery, type TilesVariant, tilesFixture } from "../_fixtures/ersatzteile";
import { type CalendarVariant, calendarFixture, TERMINE } from "../_fixtures/termine";
import { exportFixture, importFailedFixture, importReadyFixture, importRunningFixture, type TransferVariant } from "../_fixtures/transfer";
import {
  APPOINTMENT_ROWS,
  APPOINTMENTS,
  APPOINTMENTS_DISPLAY,
  FITTERS,
  LOAN_ROWS,
  LOAN_TITLES,
  LOANS,
  LOANS_DISPLAY,
  PART_ROWS,
  PART_ROWS_WORST,
  PARTS,
  PARTS_DISPLAY,
} from "../_fixtures/views";
import { WERKSTATT, WERKSTATT_BASES } from "../_fixtures/werkstatt";
import CalendarScreen from "../calendar/CalendarScreen";
import DisplayEditor from "../config/DisplayEditor";
import DisplayScreen from "../config/DisplayScreen";
import { viewTable } from "../record-values";
import TableScreen, { type TableScreenProps } from "../table/TableScreen";
import TilesScreen from "../tiles/TilesScreen";
import ExportDialog from "../transfer/ExportDialog";
import ImportDialog from "../transfer/ImportDialog";
import ViewBar from "../views/ViewBar";
import ViewScreen, { type ViewScreenProps } from "../views/ViewScreen";
import type { ViewKind } from "../views/view-kind";
import { displayOf } from "../views/view-model";
import { entryOf, type RecordsContext, tileOf } from "../views/view-records";
import HarnessFrame from "./HarnessFrame";

/**
 * Lane B's screens of Grids v2 for the browser tests, rendered from the invented fixtures by the page's address:
 * `…/<screen>?variant=plain|worst`. What a screen hands back (a download, an opened base) lands on `<body data-*>`.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const params = new URLSearchParams(location.search);
const variant = params.get("variant") ?? "plain";
/** The fixture variant of the address, if the screen has it, else its plain state. */
const pick = <V extends string>(variants: readonly V[]): V => variants.find((entry) => entry === variant) ?? variants[0]!;
const transfer = pick<TransferVariant>(["plain", "worst"]);
const screen = location.pathname.split("/").pop() ?? "";

/** The page behind a dialog: the base's sidebar over an empty column. */
const Behind = (props: { children: JSX.Element }) => (
  <HarnessFrame current="ersatzteile">
    <Pane label="Ersatzteile">
      <Empty text="Ersatzteile" />
    </Pane>
    {props.children}
  </HarnessFrame>
);

const ExportScreen = () => {
  const [open, setOpen] = createSignal(true);
  return (
    <Behind>
      <ExportDialog
        base={exportFixture(transfer)}
        open={open()}
        onOpenChange={setOpen}
        action={
          <Button
            variant="primary"
            onClick={() => {
              document.body.dataset.download = "sqlite";
              setOpen(false);
            }}
          >
            Herunterladen
          </Button>
        }
      />
    </Behind>
  );
};

const ImportScreen = (props: { status: "running" | "ready" | "failed" }) => {
  const [open, setOpen] = createSignal(true);
  const [name, setName] = createSignal("Werkstatt (Kopie)");
  const job = () =>
    props.status === "failed"
      ? importFailedFixture(transfer)
      : props.status === "ready"
        ? importReadyFixture()
        : importRunningFixture(transfer);
  return (
    <Behind>
      <ImportDialog
        job={job()}
        name={name()}
        onNameChange={setName}
        open={open()}
        onOpenChange={setOpen}
        onOpen={() => {
          document.body.dataset.opened = name();
        }}
        onOtherFile={() => {
          document.body.dataset.otherFile = "true";
        }}
      />
    </Behind>
  );
};

/** The addresses of a table's view in the harness: the same shapes the v2 router will answer. */
const viewPaths = (table: string, view: string) => ({
  view: (id: string) => `${table}?ansicht=${id}`,
  kind: (kind: ViewKind) => `${table}?ansicht=${view}&art=${kind}`,
  settings: `${table}/konfiguration`,
  newRecord: `${table}/neu`,
  newView: `${table}?ansicht=neu`,
  week: (day: string) => `${table}?ansicht=${view}&woche=${day}`,
});

const base = "/app/grids/werkstatt/ersatzteile";
const TilesPage = () => {
  const fixture = tilesFixture(pick<TilesVariant>(["plain", "worst", "many", "empty"]));
  const [state, setState] = createSignal(ersatzteileQuery.parse(params.has("lagerort") ? location.search : fixture.search).state);
  const paths = viewPaths(base, "katalog");
  return (
    <HarnessFrame
      current="ersatzteile"
      primary={{ label: ERSATZTEILE.record, icon: "plus", href: paths.newRecord }}
      head={
        <ViewBar
          views={ERSATZTEILE.views}
          view="katalog"
          record={ERSATZTEILE.record}
          paths={paths}
          count={{ shown: fixture.shown, total: ERSATZTEILE.total }}
          order={<ListOrder query={ersatzteileQuery} state={state()} onChange={setState} />}
          kind="tiles"
        />
      }
    >
      <TilesScreen
        table={ERSATZTEILE}
        view="katalog"
        newRecord={paths.newRecord}
        query={ersatzteileQuery}
        state={state()}
        viewState={ersatzteileQuery.parse(fixture.search).state}
        onQueryChange={setState}
        tiles={fixture.tiles}
        shown={fixture.shown}
        more={variant === "many" ? `${base}?nach=96` : undefined}
        current={fixture.current}
      />
    </HarnessFrame>
  );
};

const termine = "/app/grids/werkstatt/termine";
const CalendarPage = () => {
  const fixture = calendarFixture(pick<CalendarVariant>(["plain", "worst", "empty"]));
  const paths = viewPaths(termine, "woche");
  return (
    <HarnessFrame
      current="termine"
      primary={{ label: TERMINE.record, icon: "plus", href: paths.newRecord }}
      head={<ViewBar views={TERMINE.views} view="woche" record={TERMINE.record} paths={paths} />}
    >
      <CalendarScreen
        table={TERMINE}
        view="woche"
        week={TERMINE.week.start}
        timeZone="Europe/Berlin"
        now="2026-11-30T09:18:00.000Z"
        paths={paths}
        entries={fixture.entries}
        legend={TERMINE.legend}
        selected={fixture.selected}
        onMove={(id, next) => {
          document.body.dataset.moved = JSON.stringify({ id, start: next.start.toISOString(), end: next.end.toISOString() });
        }}
      />
    </HarnessFrame>
  );
};

/** What a configuration tab hands back on a change lands on `<body data-settings>`. */
const keep = (settings: unknown) => {
  document.body.dataset.settings = JSON.stringify(settings);
};

// Worst-case values stay in the harness, through the same screen and controls as the plain fixture.
const displayConfig = structuredClone(DISPLAY_CONFIGS.ersatzteile!);
const displaySettings = structuredClone(DISPLAY_SETTINGS.ersatzteile!);
const displayPreview = structuredClone(PREVIEW_RECORDS.ersatzteile!);
if (variant === "worst") {
  displayConfig.name = "ZweiradwerkstattBodenseeErsatzteilversorgung";
  displayConfig.records = 9_999_999;
  displayConfig.fields = displayConfig.fields.map((field) => ({ ...field, name: `${field.name} · 李明 🚲 ErsatzteilversorgungBodensee` }));
  displaySettings.recordName = "Aleksandra Wiśniewska-Kowalczyk";
  Object.assign(displayPreview.values, {
    name: "ZweiradwerkstattBodenseeErsatzteilversorgung 李明 🚲",
    artnr: "ERSATZTEILNUMMER00000000000000000001",
    bestand: "999.999.999 Stück",
    preis: "999.999.999,99 €",
    lagerort: "J",
    bestellstatus: "NachbestellungOhneLiefertermin",
    lieferant: "",
  });
}

/**
 * A real table's view as the server hands it to `ViewScreen`: engine rows through the views' own mapping, the views of
 * the table as tabs, "Lagerort ist Regal B" in the address of the tiles.
 */
const realContext = (table: typeof PARTS, display: typeof PARTS_DISPLAY, titles: RecordsContext["titles"] = {}): RecordsContext => ({
  baseId: WERKSTATT.id,
  table,
  display,
  locale: "de",
  titles,
  people: FITTERS,
});
const RealTilesPage = () => {
  const rows = variant === "worst" ? PART_ROWS_WORST : PART_ROWS;
  return (
    <ViewScreen
      base={WERKSTATT}
      bases={WERKSTATT_BASES}
      table={PARTS}
      shown={viewTable(PARTS, [PARTS], 1, true)}
      display={PARTS_DISPLAY}
      views={[
        { id: "1", name: "Katalog", kind: "tiles", count: 642 },
        { id: "2", name: "Liste", kind: "table", count: 642 },
      ]}
      view="1"
      // `quiet`: a view that saves no filter, so all 642 records match and the head holds "+ Filter" in its row;
      // `search`: an address with a full-text search, which a view has no field for;
      // `paged`: more records of "Regal B" than the first page holds
      viewQuery={variant === "quiet" ? "sort=name.asc" : "lagerort=Regal+B&sort=name.asc"}
      query={
        variant === "quiet"
          ? "sort=name.asc"
          : variant === "search"
            ? "lagerort=Regal+B&q=Kette&sort=name.asc"
            : "lagerort=Regal+B&sort=name.asc"
      }
      kind="tiles"
      writable
      tiles={{
        records: rows.map((row) => tileOf(row, realContext(PARTS, PARTS_DISPLAY))),
        matching: variant === "quiet" ? 642 : variant === "paged" ? 60 : rows.length,
        total: 642,
        size: rows.length,
        ...(variant === "paged" ? { next: { field: "name", direction: "asc" as const, sort: "Schlauch", id: 8 } } : {}),
      }}
    />
  );
};
const RealCalendarPage = () => (variant === "loans" ? <LoansCalendarPage /> : <TermineCalendarPage />);
/**
 * `loans`: "Ausleihen", whose records are named by the item they lend (a reference as the display title); its display
 * as the server reads it back (`displayOf`), so a title the display may not hold falls away as it would there.
 */
const loansDisplay = displayOf(LOANS, LOANS_DISPLAY);
const LoansCalendarPage = () => (
  <ViewScreen
    base={WERKSTATT}
    bases={WERKSTATT_BASES}
    table={LOANS}
    shown={viewTable(LOANS, [LOANS], 1, true)}
    display={loansDisplay}
    views={[
      { id: "1", name: "Woche", kind: "calendar", count: 4 },
      { id: "2", name: "Alle", kind: "table", count: 4 },
    ]}
    view="1"
    viewQuery=""
    query=""
    kind="calendar"
    writable
    calendar={{
      week: "2026-11-30",
      now: "2026-11-30T09:18:00.000Z",
      timeZone: "Europe/Berlin",
      entries: LOAN_ROWS.flatMap((row) => entryOf(row, realContext(LOANS, loansDisplay, LOAN_TITLES)) ?? []),
    }}
  />
);
/** `filtered`, `nomatch`: the week of an address that names a customer, two of whose appointments lie in it, or none. */
const customer = variant === "filtered" ? "Lindqvist" : variant === "nomatch" ? "Vogelsang" : "";
const TermineCalendarPage = () => (
  <ViewScreen
    base={WERKSTATT}
    bases={WERKSTATT_BASES}
    table={APPOINTMENTS}
    shown={viewTable(APPOINTMENTS, [APPOINTMENTS], 1, true)}
    display={APPOINTMENTS_DISPLAY}
    views={[
      { id: "1", name: "Woche", kind: "calendar", count: 8 },
      { id: "2", name: "Alle", kind: "table", count: 56 },
    ]}
    view="1"
    viewQuery=""
    query={customer && `kunde=${customer}`}
    kind="calendar"
    writable
    calendar={{
      week: "2026-11-30",
      now: "2026-11-30T09:18:00.000Z",
      timeZone: "Europe/Berlin",
      entries: (variant === "empty" ? [] : APPOINTMENT_ROWS)
        .filter((row) => String(row.kunde).includes(customer))
        .flatMap((row) => entryOf(row, realContext(APPOINTMENTS, APPOINTMENTS_DISPLAY)) ?? []),
    }}
  />
);

// a board reads a real engine in the test (_fixtures/board-engine.ts), which serves its props as the server renders them
const boardView: ViewScreenProps | undefined =
  screen === "view-board" ? await fetch(`/__grids-board${location.search}`).then((response) => response.json()) : undefined;

// Template acceptance serves the installed base's calendar and table through the same screen components.
const templateView: { kind: "calendar"; props: ViewScreenProps } | { kind: "table"; props: TableScreenProps } | undefined =
  screen === "view-template" ? await fetch(`/__grids-template${location.search}`).then((response) => response.json()) : undefined;

const screens: Record<string, () => JSX.Element> = {
  "view-tiles": () => <RealTilesPage />,
  "view-board": () => (boardView ? <ViewScreen {...boardView} /> : <Empty illustration={<Illustration name="error" />} text="No board" />),
  "view-template": () =>
    templateView?.kind === "table" ? (
      <TableScreen {...templateView.props} />
    ) : templateView ? (
      <ViewScreen {...templateView.props} />
    ) : (
      <Empty illustration={<Illustration name="error" />} text="No template view" />
    ),
  "view-calendar": () => <RealCalendarPage />,
  darstellung: () => (
    <DisplayScreen
      base={WERKSTATT}
      bases={WERKSTATT_BASES}
      config={displayConfig}
      settings={displaySettings}
      preview={displayPreview}
      views={2}
      onChange={keep}
    />
  ),
  // the tab as the page mounts it: its changes go to the display API, which a test routes
  "darstellung-editor": () => (
    <DisplayEditor
      base={WERKSTATT}
      bases={WERKSTATT_BASES}
      config={displayConfig}
      settings={displaySettings}
      preview={displayPreview}
      views={2}
      editable
    />
  ),
  calendar: () => <CalendarPage />,
  tiles: () => <TilesPage />,
  export: () => <ExportScreen />,
  "import-running": () => <ImportScreen status="running" />,
  "import-ready": () => <ImportScreen status="ready" />,
  "import-failed": () => <ImportScreen status="failed" />,
};

// as inside Cloud, this screen's links leave by a page swap, which hears unsaved input first
if (screen === "darstellung-editor") {
  document.body.dataset.navShell = "";
  document.body.dataset.navScope = "/app/grids";
  host.dataset.navRoot = "";
  installPageSwap();
}

render(
  () => (
    <LocaleProvider locale="de">
      {(screens[screen] ?? (() => <Empty illustration={<Illustration name="error" />} text={`No screen ${screen}`} />))()}
    </LocaleProvider>
  ),
  host,
);
