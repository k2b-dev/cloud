import { render } from "solid-js/web";
import { Bar, List, Pane, Row, SplitButton, Tabs, Workspace } from "../src/v2";

// A split button as the page's main action (SplitButton floats): "Neue Aufgabe" with a menu of the other ways ("Neuer
// Termin", templates), repeated as `Workspace primary` for the phone's floating button. What was pressed lands on window
// for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SplitPressed?: string[];
  }
}

window.__k2SplitPressed = [];
const press = (what: string) => () => window.__k2SplitPressed?.push(what);
const ways = [
  { label: "Neuer Termin", icon: "calendar-plus", onClick: press("termin") },
  { title: "Vorlagen", items: [{ label: "Messe-Checkliste", icon: "template", onClick: press("vorlage") }] },
] as const;

const root = document.getElementById("root");
if (!root) throw new Error("split-button: #root is missing");
render(
  () => (
    <Workspace
      head={
        <Bar
          start={<Tabs label="Ansichten" items={[{ label: "Liste", current: true }, { label: "Tabelle" }]} />}
          end={
            <SplitButton
              variant="primary"
              floats
              action={{ label: "Neue Aufgabe", icon: "plus", onClick: press("aufgabe") }}
              label="Weitere Arten anlegen"
              items={ways}
            />
          }
        />
      }
      primary={{ label: "Neue Aufgabe", icon: "plus", onClick: press("fab") }}
    >
      <Pane label="Aufgaben">
        <List label="Aufgaben">
          <Row icon="circle" lines={["Agenda für den Partnertag entwerfen"]} />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
