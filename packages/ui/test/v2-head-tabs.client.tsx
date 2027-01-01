import { render } from "solid-js/web";
import { List, Pane, RecordHead, Row, Tabs, Workspace } from "../src/v2";

// A record whose head scrolls away, with its tabs under it (src/v2/head-tabs.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("head tabs: #root is missing");

render(
  () => (
    <Workspace>
      <Pane
        detail
        headScrolls
        label="Einlieferung EL-2611-00038"
        head={
          <RecordHead
            name="Einlieferung EL-2611-00038"
            mark={{ icon: "package" }}
            facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]}
            tabs={
              <Tabs
                label="Ansichten"
                items={[
                  { label: "Posten", href: "#posten", current: true, count: 24 },
                  { label: "Verlauf", href: "#verlauf", count: 3 },
                  { label: "Dateien", href: "#dateien" },
                ]}
              />
            }
          />
        }
      >
        <List label="Posten">
          {Array.from({ length: 40 }, (_, index) => (
            <Row lines={[`BR4${index} Stuhl aus Eiche`, "Fertig"]} />
          ))}
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
