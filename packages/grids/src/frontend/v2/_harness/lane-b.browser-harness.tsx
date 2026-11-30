import { LocaleProvider } from "@k2b/ui";
import { Empty, Pane } from "@k2b/ui/v2";
import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { exportFixture, importFailedFixture, importReadyFixture, importRunningFixture, type TransferVariant } from "../_fixtures/transfer";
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
const variant = (params.get("variant") ?? "plain") as TransferVariant;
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
        base={exportFixture(variant)}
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
      ? importFailedFixture(variant)
      : props.status === "ready"
        ? importReadyFixture()
        : importRunningFixture(variant);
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

const screens: Record<string, () => JSX.Element> = {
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
