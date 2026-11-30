import { LocaleProvider } from "@k2b/ui";
import { Empty, Pane } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { ERSATZTEILE, ersatzteileQuery, type TilesVariant, tilesFixture } from "../_fixtures/ersatzteile";
import { type CalendarVariant, calendarFixture, TERMINE } from "../_fixtures/termine";
import { exportFixture, importFailedFixture, importReadyFixture, importRunningFixture, type TransferVariant } from "../_fixtures/transfer";
import CalendarScreen from "../calendar/CalendarScreen";
import TilesScreen from "../tiles/TilesScreen";
import ExportDialog from "../transfer/ExportDialog";
import ImportDialog from "../transfer/ImportDialog";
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
      <Empty icon="layout-grid" text="Ersatzteile" />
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
        onDownload={(options) => {
          document.body.dataset.download = JSON.stringify(options);
          setOpen(false);
        }}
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

const base = "/app/grids/v2/werkstatt/ersatzteile";
const TilesPage = () => {
  const fixture = tilesFixture(pick<TilesVariant>(["plain", "worst", "many", "empty"]));
  const [state, setState] = createSignal(ersatzteileQuery.parse(params.has("lagerort") ? location.search : fixture.search).state);
  return (
    <HarnessFrame current="ersatzteile" primary={{ label: ERSATZTEILE.record, icon: "plus", href: `${base}/neu` }}>
      <TilesScreen
        table={ERSATZTEILE}
        views={ERSATZTEILE.views}
        view="katalog"
        paths={{
          view: (id) => `${base}?ansicht=${id}`,
          kind: (kind) => `${base}?ansicht=katalog&art=${kind}`,
          settings: `${base}/konfiguration`,
          newRecord: `${base}/neu`,
          newView: `${base}?ansicht=neu`,
        }}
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

const termine = "/app/grids/v2/werkstatt/termine";
const CalendarPage = () => {
  const fixture = calendarFixture(pick<CalendarVariant>(["plain", "worst", "empty"]));
  return (
    <HarnessFrame current="termine" primary={{ label: TERMINE.record, icon: "plus", href: `${termine}/neu` }}>
      <CalendarScreen
        table={TERMINE}
        views={TERMINE.views}
        view="woche"
        week={TERMINE.week.start}
        timeZone="Europe/Berlin"
        now="2026-11-30T09:18:00.000Z"
        paths={{
          view: (id) => `${termine}?ansicht=${id}`,
          kind: (kind) => `${termine}?ansicht=woche&art=${kind}`,
          settings: `${termine}/konfiguration`,
          newRecord: `${termine}/neu`,
          newView: `${termine}?ansicht=neu`,
          week: (day) => `${termine}?ansicht=woche&woche=${day}`,
        }}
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

const screens: Record<string, () => JSX.Element> = {
  calendar: () => <CalendarPage />,
  tiles: () => <TilesPage />,
  export: () => <ExportScreen />,
  "import-running": () => <ImportScreen status="running" />,
  "import-ready": () => <ImportScreen status="ready" />,
  "import-failed": () => <ImportScreen status="failed" />,
};

render(
  () => (
    <LocaleProvider locale="de">{(screens[screen] ?? (() => <Empty icon="alert-circle" text={`No screen ${screen}`} />))()}</LocaleProvider>
  ),
  host,
);
