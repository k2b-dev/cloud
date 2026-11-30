import { render } from "solid-js/web";
import { Bar, Button, Menu, Pane, RecordHead, Text, Workspace } from "../src/v2";

// A Spaces item's head as spaces-v2-mockup v7 draws it: on the tint a row with "‹ ›", "4 von 12" and the deeds (its
// main action the twin of the workspace's floating one), then the item's sign, name and facts. The row is the head's
// `bar`: no line under it and on the head's edge. Under the head a plain bar of the content with the same twin.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-bar: #root is missing");
render(
  () => (
    <Workspace primary={{ label: "Neue Aufgabe", icon: "plus" }}>
      <Pane
        label="Agenda für den Partnertag"
        head={
          <RecordHead
            name="Agenda für den Partnertag"
            mark={{ icon: "circle-check", color: "#16a34a" }}
            meta="Aufgabe · Planung · angelegt von Kim am 24. Nov."
            facts={[
              { label: "Fällig", value: "Heute, 12:00" },
              { label: "Status", value: "In Arbeit" },
            ]}
            bar={
              <Bar
                start={
                  <>
                    <Button icon="chevron-up" label="Vorherige Aufgabe" />
                    <Button icon="chevron-down" label="Nächste Aufgabe" />
                    <Text type="meta">4 von 12</Text>
                  </>
                }
                end={
                  <>
                    <Button floats variant="primary" icon="plus">
                      Neue Aufgabe
                    </Button>
                    <Button icon="lock-open">Freigeben</Button>
                    <Menu label="Weitere Aktionen" items={[{ label: "Kopieren" }]} />
                  </>
                }
              />
            }
          />
        }
      >
        <Bar
          end={
            <Button floats icon="plus">
              Neue Aufgabe
            </Button>
          }
          start={<Text>Unteraufgaben</Text>}
        />
        <Text>Eine Seite für den Partnertag.</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
