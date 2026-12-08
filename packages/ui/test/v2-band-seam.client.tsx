import { render } from "solid-js/web";
import { Band, List, Pane, Row, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

// A split whose first pane ends in a band (src/v2/band-seam.browser.test.ts): on the phone the panes stand one under
// the other, and the seam is the line between them.
const root = document.getElementById("root");
if (!root) throw new Error("band-seam: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane label="Stand">
          <Band label="Abgleich">
            <p>Abgleich heute, 09:12</p>
          </Band>
          <Band label="Hinweis" tone="note">
            <p>Drei Buchungen warten auf eine Zuordnung.</p>
          </Band>
        </Pane>
        <Pane label="Buchungen">
          <List label="Buchungen">
            <Row lines={["Miete Dezember", "Offen"]} />
          </List>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
