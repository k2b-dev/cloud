import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Input, Pane, Table, Workspace } from "../src/v2";

// A table of files with the deeds of each row (`Table menu`) in Files' groups: "Öffnen" and "Herunterladen", then
// "Umbenennen" on F2 and "Duplizieren", then "In den Papierkorb" on Delete. Renaming "Aufmaß" fails; the trash takes a
// moment. The rows open their detail (`#open=`, so the page stays); `?tree` lays them out in levels, where the row
// itself takes the focus, and `?plain` opens nothing, so the rows take the focus. `?inner` puts a field in "Angebot"'s
// row (a rename in place) and a button in each row that opens a dialog. The page has a key of its own, U, as Files'
// "Dateien hochladen", and a field. What ran lands in `window.__deeds`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __deeds?: string[];
  }
}

const did = (deed: string) => {
  window.__deeds = [...(window.__deeds ?? []), deed];
};

type File = { id: string; name: string; size: string; children?: File[] };
const files: File[] = [
  { id: "fotos", name: "Fotos", size: "", children: [{ id: "front", name: "Ansicht Front Eiche.jpg", size: "4,2 MB" }] },
  { id: "angebot", name: "Angebot 2026-118.pdf", size: "312 KB" },
  { id: "aufmass", name: "Aufmaß Küche Lindqvist.dxf", size: "1,8 MB" },
];

const search = new URLSearchParams(location.search);
const tree = search.has("tree");
const plain = search.has("plain");
const inner = search.has("inner");

// the page's own key: U uploads, wherever the focus is but a field
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.key !== "u" || (event.target instanceof Element && event.target.closest("input"))) return;
  did("page:u");
});

const root = document.getElementById("root");
if (!root) throw new Error("table-deeds: #root is missing");
render(() => {
  const [details, setDetails] = createSignal<File>();
  return (
    <Workspace>
      <Pane label="Küche Lindqvist">
        <Input label="Notiz" />
        <Table
          label="Dateien"
          rows={files}
          rowKey={(file) => file.id}
          open={plain ? undefined : (file) => ({ href: `#open=${file.id}` })}
          columns={[
            { title: "Name", rest: true, width: { min: 200, default: 320 }, cell: (file) => file.name },
            { title: "Größe", width: { fixed: 100 }, align: "end", cell: (file) => file.size },
            ...(inner
              ? [
                  {
                    title: "Umbenennen",
                    width: { fixed: 220 },
                    cell: (file: File) => (file.id === "angebot" ? <input aria-label="Neuer Name" value={file.name} /> : ""),
                  },
                  {
                    title: "Info",
                    width: { fixed: 120 },
                    cell: (file: File) => <Button onClick={() => setDetails(file)}>Details</Button>,
                  },
                ]
              : []),
          ]}
          menu={(file) => [
            { label: "Öffnen", icon: "external-link", onClick: () => did(`open:${file.id}`) },
            { label: "Herunterladen", icon: "download", onClick: () => did(`download:${file.id}`) },
            "separator",
            {
              label: "Umbenennen",
              icon: "pencil",
              keys: "F2",
              key: "F2",
              onClick: () => (file.id === "aufmass" ? Promise.reject(new Error("gesperrt")) : did(`rename:${file.id}`)),
            },
            { label: "Duplizieren", icon: "copy", onClick: () => did(`duplicate:${file.id}`) },
            {
              label: "In den Papierkorb",
              icon: "trash",
              danger: true,
              keys: "Entf",
              key: "Delete",
              onClick: () => new Promise<void>((done) => setTimeout(() => done(did(`trash:${file.id}`)), 300)),
            },
          ]}
          phone={(file) => ({ lines: [file.name, file.size || "Ordner"] })}
          {...(tree
            ? {
                tree: {
                  expanded: [],
                  onExpandedChange: () => {},
                  children: (file: File) => file.children,
                  branch: (file: File) => Boolean(file.children),
                },
              }
            : {})}
        />
        <Dialog
          title={details()?.name ?? ""}
          open={details() !== undefined}
          onOpenChange={(open) => !open && setDetails()}
          foot={<Button onClick={() => setDetails()}>Fertig</Button>}
        >
          <Button>Vorschau</Button>
        </Dialog>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
