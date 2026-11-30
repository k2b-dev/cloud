import { render } from "solid-js/web";
import { List, Pane, Row, Workspace } from "../src/v2";

// A note's table of contents as Notebooks shows it in its details ("Inhalt"): headings and their sub-headings, one
// level further in each, joined by tree lines (List treeLines). The last child ends its line; "Kosten" starts anew.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const outline = [
  { level: 1, title: "Überblick" },
  { level: 2, title: "Anlieferung anmelden" },
  { level: 3, title: "Zeitfenster" },
  { level: 3, title: "Papiere und Lieferschein" },
  { level: 2, title: "Abholung" },
  { level: 1, title: "Kosten" },
  { level: 2, title: "Pauschale je Palette" },
] as const;

const root = document.getElementById("root");
if (!root) throw new Error("tree-lines: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Inhalt">
        <List label="Inhalt" treeLines>
          {outline.map((entry) => (
            // the heading read now is the open row: its tint keeps the lines
            <Row level={entry.level} lines={[entry.title]} href={`#${entry.title}`} current={entry.title === "Zeitfenster"} />
          ))}
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
