import { render } from "solid-js/web";
import { Input, Pane, Table, Workspace } from "../src/v2";

// A table of files with the deeds of each row (`Table menu`): "Öffnen", "Umbenennen" on F2 and "In den Papierkorb" on
// Delete, as Files' rows have them. The rows open their detail (`#open=`, so the page stays); `?tree` lays them out in
// levels, where the row itself takes the focus. The page has a key of its own, U, as Files' "Dateien hochladen", and a
// field. What ran lands in `window.__deeds`.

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

const tree = new URLSearchParams(location.search).has("tree");

// the page's own key: U uploads, wherever the focus is but a field
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.key !== "u" || (event.target instanceof Element && event.target.closest("input"))) return;
  did("page:u");
});

const root = document.getElementById("root");
if (!root) throw new Error("table-deeds: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Küche Lindqvist">
        <Input label="Notiz" />
        <Table
          label="Dateien"
          rows={files}
          rowKey={(file) => file.id}
          open={(file) => ({ href: `#open=${file.id}` })}
          columns={[
            { title: "Name", rest: true, width: { min: 200, default: 320 }, cell: (file) => file.name },
            { title: "Größe", width: { fixed: 100 }, align: "end", cell: (file) => file.size },
          ]}
          menu={(file) => [
            { label: "Öffnen", icon: "external-link", onClick: () => did(`open:${file.id}`) },
            "separator",
            { label: "Umbenennen", icon: "pencil", meta: "F2", key: "F2", onClick: () => did(`rename:${file.id}`) },
            {
              label: "In den Papierkorb",
              icon: "trash",
              danger: true,
              meta: "Entf",
              key: "Delete",
              onClick: () => did(`trash:${file.id}`),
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
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
