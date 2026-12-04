import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  attachWorkspaces,
  Pane,
  ProgressTray,
  type ProgressTrayRow,
  SelectionBar,
  Table,
  UnsavedBar,
  useToast,
  Workspace,
} from "../src/v2";

/** Hands the page's toast to the test. */
const ToastHook = () => {
  const toast = useToast();
  window.__tray.toast = (text = "Ordner angelegt") => toast(text);
  return null;
};

// A folder that uploads into itself while the person goes on (approved mockup cloud-dev/files-v2-mockup v4, image 06):
// a list, a floating main action on the phone, the SelectionBar while rows are chosen, and the ProgressTray with the
// files worth a look. Hooks on `window` put it into each state. With `?static` the page is the markup alone, as a
// server sends a Workspace outside an island, and `attachWorkspaces` brings it alive; `?unsaved` starts with a change.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __tray: {
      choose: (count: number) => void;
      open: (on: boolean) => void;
      shown: (on: boolean) => void;
      unsaved: (on: boolean) => void;
      /** A second tray of the workspace, hidden: it takes no room, and takes none from the first. */
      other: (on: boolean) => void;
      /** Shows a toast, as a page does after a deed; "Ordner angelegt" by default. */
      toast: (text?: string) => void;
      many: (on: boolean) => void;
      retried: string[];
      cancelled: number;
    };
  }
}

const files = Array.from({ length: 40 }, (_, index) => ({ id: `f${index}`, name: `Datei ${index + 1}.pdf`, size: `${index + 1},2 MB` }));
const pieces = (many: boolean): ProgressTrayRow[] => {
  const rows: ProgressTrayRow[] = [
    {
      key: "IMG_4471.jpg",
      label: "IMG_4471.jpg",
      mark: { icon: "photo", color: "#be185d" },
      state: "failed",
      error: "Keine Antwort vom Dateiserver",
    },
    { key: "IMG_4472.jpg", label: "IMG_4472.jpg", mark: { icon: "photo", color: "#be185d" }, state: "running", detail: "3,8 von 5,1 MB" },
    { key: "IMG_4473.jpg", label: "IMG_4473.jpg", mark: { icon: "photo", color: "#be185d" }, state: "waiting", detail: "wartet" },
  ];
  if (!many) return rows;
  // what runs at once, the failures and the next ones waiting: the app keeps the list short however many files go
  return [
    ...rows,
    ...Array.from(
      { length: 9 },
      (_, index): ProgressTrayRow => ({
        key: `Scan ${index + 1}.pdf`,
        label: `Scan ${index + 1} mit einem sehr langen Namen aus dem Archiv der Werkstatt.pdf`,
        mark: { icon: "file-type-pdf", color: "#dc2626" },
        state: index % 3 === 0 ? "failed" : "waiting",
        ...(index % 3 === 0
          ? { error: "Kein Platz mehr in der Ablage. Leere den Papierkorb oder frag die Verwaltung nach mehr Speicher." }
          : { detail: "wartet" }),
      }),
    ),
  ];
};

const root = document.getElementById("root");
if (!root) throw new Error("progress-tray: #root is missing");
const params = new URLSearchParams(location.search);
const app = () => {
  const [chosen, setChosen] = createSignal<readonly string[]>([]);
  const [open, setOpen] = createSignal(true);
  const [shown, setShown] = createSignal(true);
  const [unsaved, setUnsaved] = createSignal(params.has("unsaved"));
  const [other, setOther] = createSignal(false);
  const [many, setMany] = createSignal(params.has("many"));
  const retried: string[] = [];
  window.__tray = {
    choose: (count) => setChosen(files.slice(0, count).map((file) => file.id)),
    open: setOpen,
    shown: setShown,
    unsaved: setUnsaved,
    other: setOther,
    toast: () => undefined,
    many: setMany,
    retried,
    cancelled: 0,
  };
  const rows = () => pieces(many()).map((row) => (row.state === "failed" ? { ...row, onRetry: () => void retried.push(row.key) } : row));
  return (
    <LocaleProvider locale="de">
      <Workspace primary={{ label: "Neu", icon: "plus", onClick: () => undefined }}>
        <Pane label="Fotos Baustelle">
          <Table
            label="Dateien"
            rowKey={(file) => file.id}
            rows={files}
            columns={[
              { title: "Name", cell: (file) => file.name },
              { title: "Größe", align: "end", cell: (file) => file.size },
            ]}
            select={{ selected: chosen(), onChange: setChosen, all: "Alle Dateien", row: (file) => file.name }}
          />
          <SelectionBar
            count={chosen().length}
            actions={[{ label: "Verschieben", icon: "folder-symlink", onClick: () => undefined }]}
            onClear={() => setChosen([])}
          />
          {unsaved() && <UnsavedBar changes={{ count: () => 1, discard: () => setUnsaved(false), save: async () => setUnsaved(false) }} />}
          <ToastHook />
          {shown() && (
            <ProgressTray
              title="Hochladen nach „Fotos Baustelle“"
              icon="upload"
              summary={many() ? "14 von 2.300 Dateien · 1 % · ca. 40 Min." : "14 von 23 Dateien · 61 % · ca. 2 Min."}
              progress={many() ? 0.01 : 0.61}
              rows={rows()}
              foot={many() ? "4 Fehler · 2.282 warten" : "1 Fehler · 8 warten"}
              action={{
                label: "Alle abbrechen",
                onClick: () => {
                  window.__tray.cancelled++;
                },
              }}
              open={open()}
              onOpenChange={setOpen}
              announce={many() ? "14 von 2.300 Dateien hochgeladen, 4 Fehler" : "14 von 23 Dateien hochgeladen, 1 Fehler"}
            />
          )}
          {other() && (
            <div hidden>
              <ProgressTray
                title="Hochladen nach „Angebote“"
                icon="upload"
                summary="1 von 2 Dateien · 50 %"
                progress={0.5}
                rows={[]}
                open={false}
                onOpenChange={() => undefined}
                announce=""
              />
            </div>
          )}
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
if (params.has("static")) {
  // the server's markup: drawn once, then only the markup stays, and the page's frame attaches it
  const drawn = document.createElement("div");
  const stop = render(app, drawn);
  const markup = drawn.innerHTML;
  stop();
  root.innerHTML = markup;
  attachWorkspaces();
} else render(app, root);
window.__k2Mounted = true;
