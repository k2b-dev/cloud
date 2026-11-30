import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { List, Menu, Pane, Row, Section, Workspace } from "../src/v2";

// Task rows with a tick (Row tick): three open tasks, one done, a date between them (its symbol in the same lead
// place), and a selection row of another list for comparison. `refuse` never takes a tick, as a server that says no,
// so the tick springs back. The app's state is on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TickDone?: Record<string, boolean>;
    __k2TickChanges?: string[];
  }
}

const tasks = [
  { id: "agenda", title: "Agenda für den Partnertag entwerfen", note: "In Arbeit · 2/4" },
  { id: "badges", title: "Namensschilder für 120 Gäste bestellen", note: "Geplant" },
  { id: "refuse", title: "Vertrag unterschreiben lassen", note: "Wartet auf die Freigabe" },
  { id: "power", title: "Dem Standbauer wegen der Stromanschlüsse antworten", note: "Erledigt" },
];

const [done, setDone] = createSignal<Record<string, boolean>>({ power: true });
window.__k2TickChanges = [];
const dots = () => <Menu label="Mehr" items={[{ label: "Löschen", icon: "trash", onClick: () => {} }]} />;

const root = document.getElementById("root");
if (!root) throw new Error("row-tick: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aufgaben">
        <Section title="Heute" count="5">
          <List label="Heute">
            <Row icon="calendar-event" lines={["Wochenplanung"]} meta="bis 10:00 · Raum 2" href="#planung" />
            <For each={tasks}>
              {(task) => (
                <Row
                  lines={[task.title]}
                  meta={task.note}
                  href={`#${task.id}`}
                  tick={{
                    done: !!done()[task.id],
                    onChange: (value) => {
                      window.__k2TickChanges?.push(`${task.id}:${value}`);
                      if (task.id === "refuse") return;
                      setDone({ ...done(), [task.id]: value });
                      window.__k2TickDone = done();
                    },
                  }}
                  end={dots()}
                  endOnHover
                />
              )}
            </For>
          </List>
        </Section>
        <Section title="Zum Vergleich: Auswahl" count="1">
          <List label="Auswahl">
            <Row icon="file" lines={["Angebot Lindqvist"]} select={{ selected: true, onChange: () => {} }} href="#angebot" />
          </List>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2TickDone = done();
window.__k2Mounted = true;
