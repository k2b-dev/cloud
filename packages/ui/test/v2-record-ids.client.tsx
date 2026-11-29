import { render } from "solid-js/web";
import { Bar, Button, List, Pane, RecordHead, Row, Workspace } from "../src/v2";

// A record open beside its list (as Tools' detail): a long name and two identifiers in a head with actions, in a detail
// pane of 560 px. Without room the identifiers give way first, cut with "…", then the name.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-ids: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane label="Werkzeuge">
          <List label="Werkzeuge">
            <Row icon="tool" lines={["PDF in Markdown umwandeln"]} current />
          </List>
        </Pane>
        <Pane
          label="Werkzeug"
          detail
          width={{ fixed: 560 }}
          head={
            <Bar
              start={
                <RecordHead
                  name="Dokument in Markdown umwandeln mit Seitenumbrüchen"
                  ids={[
                    { label: "Lauf", value: "R-2026-11-29-0042", copy: true },
                    { label: "Zeit", value: "heute, 09:42" },
                  ]}
                />
              }
              end={
                <>
                  <Button icon="refresh">Erneut</Button>
                  <Button variant="ghost" icon="x" label="Schließen" closes />
                </>
              }
            />
          }
        >
          <List label="Ergebnis">
            <Row icon="file" lines={["ergebnis.md"]} />
          </List>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
