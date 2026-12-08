import { render } from "solid-js/web";
import { Button, Canvas, List, Pane, RecordHead, Row, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

// A page with a `top` (its figure above the list), and a record open beside the list whose head scrolls away
// (src/v2/head-scrolls-top.browser.test.ts).
const root = document.getElementById("root");
if (!root) throw new Error("head-scrolls-top: #root is missing");
render(
  () => (
    <Workspace
      top={
        <Canvas label="Stand" height={96}>
          <p>Abgleich heute, 09:12</p>
        </Canvas>
      }
    >
      <Pane.Split>
        <Pane label="Einlieferungen">
          <List label="Einlieferungen">
            <Row lines={["EL-2611-00038", "Teilweise im Verkauf"]} />
          </List>
        </Pane>
        <Pane
          detail
          headScrolls
          label="Einlieferung EL-2611-00038"
          back={{ label: "Einlieferungen", href: "#einlieferungen" }}
          head={
            <RecordHead
              name="Einlieferung EL-2611-00038"
              facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]}
              actions={<Button icon="printer">Laufzettel</Button>}
            />
          }
        >
          <List label="Listen">
            {Array.from({ length: 40 }, (_, index) => (
              <Row lines={[`BR4${index}`, "Fertig"]} />
            ))}
          </List>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
