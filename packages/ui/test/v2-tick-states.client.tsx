import { render } from "solid-js/web";
import { List, Pane, Row, Section, Workspace } from "../src/v2";

// The ticks of a task list in their states (Row tick): an open task, one a reader may not tick off (disabled, done and
// not done), and one whose change is being saved; every change asked for lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TickAsked?: string[];
  }
}

window.__k2TickAsked = [];
const ask = (id: string) => (done: boolean) => window.__k2TickAsked?.push(`${id}:${done}`);

const root = document.getElementById("root");
if (!root) throw new Error("tick-states: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aufgaben">
        <Section title="Heute" count="4">
          <List label="Heute">
            <Row lines={["Agenda für den Partnertag entwerfen"]} tick={{ done: false, onChange: ask("open") }} />
            <Row lines={["Vertrag unterschreiben lassen"]} tick={{ done: false, disabled: true, onChange: ask("reader") }} />
            <Row lines={["Stromanschlüsse klären"]} tick={{ done: true, disabled: true, onChange: ask("reader-done") }} />
            <Row lines={["Namensschilder bestellen"]} tick={{ done: true, saving: true, onChange: ask("saving") }} />
          </List>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
