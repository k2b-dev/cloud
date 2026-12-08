import { For } from "solid-js";
import { render } from "solid-js/web";
import { Pane, Row, Workspace } from "../src/v2";

// A folder's list with "Neu" as the page's main action, whose entries say what it makes (Files, Grids): on the phone
// the floating button opens them as its menu. The test reads which entry the person chose from `__k2Chosen`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2FabChosen: string[];
  }
}

window.__k2FabChosen = [];
const choose = (label: string) => () => void window.__k2FabChosen.push(label);
const rows = Array.from({ length: 30 }, (_, index) => `Datei ${index + 1}.pdf`);

const root = document.getElementById("root");
if (!root) throw new Error("fab menu: #root is missing");
render(
  () => (
    <Workspace
      primary={{
        label: "Neu",
        icon: "plus",
        items: [
          { label: "Dateien hochladen", icon: "upload", onClick: choose("Dateien hochladen") },
          { label: "Ordner hochladen", icon: "folder-up", onClick: choose("Ordner hochladen") },
          { label: "Neuer Ordner", icon: "folder-plus", onClick: choose("Neuer Ordner") },
          "separator",
          { label: "Markdown-Dokument", icon: "markdown", onClick: choose("Markdown-Dokument") },
        ],
      }}
    >
      <Pane label="Küche Lindqvist">
        <For each={rows}>{(row) => <Row lines={[row]} meta="1,2 MB" />}</For>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
