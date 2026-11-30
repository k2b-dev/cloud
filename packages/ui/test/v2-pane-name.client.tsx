import { For } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Facts, List, Menu, Pane, PaneName, Row, Section, Text, Workspace } from "../src/v2";

// An open task beside its list (PaneName): the detail's head holds the way through the list, the position "4 von 12"
// and the deeds; the task's own head (its name and facts) is the first part of the detail. Scrolled past it, the head
// shows the task's name in the place of the position. The body is long enough to scroll at every width.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const name = "Agenda für den Partnertag entwerfen und mit allen Partnern abstimmen";
const steps = Array.from({ length: 60 }, (_, index) => `Schritt ${index + 1}: Themen sammeln und ordnen`);

const root = document.getElementById("root");
if (!root) throw new Error("pane-name: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane label="Aufgaben" width={{ min: 320, default: 400 }}>
          <List label="Aufgaben">
            <Row icon="circle" lines={["Agenda für den Partnertag entwerfen"]} current />
            <Row icon="circle" lines={["Namensschilder bestellen"]} />
          </List>
        </Pane>
        <Pane
          label="Aufgabe"
          detail
          head={
            <Bar
              start={
                <>
                  <Button variant="ghost" icon="chevron-up" label="Vorige Aufgabe" />
                  <Button variant="ghost" icon="chevron-down" label="Nächste Aufgabe" />
                  <PaneName name={name}>4 von 12</PaneName>
                </>
              }
              end={
                <>
                  <Button icon="check">Erledigt</Button>
                  <Menu label="Mehr" items={[{ label: "Löschen", icon: "trash", onClick: () => {} }]} />
                </>
              }
            />
          }
        >
          <Section title={name}>
            <Facts
              items={[
                { label: "Fällig", value: "Heute, 12:00" },
                { label: "Status", value: "In Arbeit" },
              ]}
            />
          </Section>
          <Section title="Schritte" count={String(steps.length)}>
            <For each={steps}>{(step) => <Text>{step}</Text>}</For>
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
