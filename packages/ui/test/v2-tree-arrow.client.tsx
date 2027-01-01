import { render } from "solid-js/web";
import { List, Pane, Row, Table, Workspace } from "../src/v2";

// A tree in a table and in a list whose rows have two or three lines (src/v2/tree-arrow.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("tree arrow: #root is missing");

type Folder = { key: string; name: string; note: string; children?: Folder[] };
const pair = (first: string, second: string) => ({ lines: [first, second] as const });
const folders: Folder[] = [
  {
    key: "angebote",
    name: "Angebote",
    note: "3 Dateien",
    children: [{ key: "kueche", name: "Küche Lindqvist", note: "Entwurf" }],
  },
  { key: "rechnungen", name: "Rechnungen", note: "12 Dateien", children: [] },
  { key: "fotos", name: "Fotos", note: "nicht geladen" },
];

render(
  () => (
    <Workspace>
      <Pane label="Dateien">
        <Table
          label="Dateien"
          columns={[
            { title: "Name", cell: (folder: Folder) => pair(folder.name, folder.note) },
            { title: "Stand", cell: (folder: Folder) => folder.note },
          ]}
          rows={folders}
          rowKey={(folder) => folder.key}
          select={{ selected: [], onChange: () => undefined, all: "Alle", row: (folder) => folder.name }}
          menu={() => [{ label: "Öffnen", onClick: () => undefined }]}
          tree={{
            expanded: ["angebote"],
            children: (folder) => folder.children,
            branch: (folder) => folder.children !== undefined || folder.key === "fotos",
            load: () => Promise.reject(new Error("offline")),
            more: (folder) => (folder?.key === "angebote" ? 4 : undefined),
            loadMore: () => new Promise<void>(() => undefined),
          }}
        />
        <List label="Ordner" treeLines onExpandedChange={() => undefined}>
          <Row value="a" level={1} expanded lines={["Angebote", "3 Dateien"]} />
          <Row value="b" level={2} expanded lines={["Küche Lindqvist", "Entwurf"]} />
          <Row value="c" level={3} expanded={false} lines={["Lieferschein", "Gesendet", "Lieferung im Januar"]} />
          <Row value="d" level={1} lines={["Rechnungen", "12 Dateien"]} />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
