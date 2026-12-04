import { render } from "solid-js/web";
import { Button, List, menuKeys, Pane, Row, StatusRow, Workspace } from "../src/v2";

// A column of categories whose status row names the column's keys at its end, before a filter: ↑ ↓ choose, → ← open
// and close a level, ⌘ ↵ (Strg + ↵ elsewhere) takes the chosen one.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("status-shortcuts: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        label="Kategorien"
        status={
          <StatusRow
            lead="15 Kategorien"
            shortcuts={[
              { keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Wählen" },
              { keys: [menuKeys("arrowright"), menuKeys("arrowleft")], label: "Auf- und zuklappen" },
              { keys: menuKeys("mod+enter"), label: "Übernehmen" },
            ]}
            filters={
              <Button icon="filter" pressed={false}>
                Leere
              </Button>
            }
          />
        }
      >
        <List>
          <Row lines={["Holz"]} icon="package" />
          <Row lines={["Beschläge"]} icon="package" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
