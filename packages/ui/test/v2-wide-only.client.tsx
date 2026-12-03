import { render } from "solid-js/web";
import { Bar, Button, Pane, Section, Text, Workspace } from "../src/v2";

// A task for a wide screen only (`Pane wideOnly`, `Button wideOnly`; test of src/v2/wide-only.browser.test.ts): a table's
// settings, with the deed that opens them in another pane's head. On the phone the settings say one sentence in place
// of their content, and the deed is not there.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("wide only: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane
          label="Kunden"
          head={
            <Bar
              start={<Text type="lead">Kunden</Text>}
              end={<Button variant="ghost" icon="settings" label="Tabelle einrichten" href="#einrichten" wideOnly />}
            />
          }
        >
          <Text>12 Kunden</Text>
        </Pane>
        <Pane label="Felder" head={<Bar start={<Text type="lead">Felder</Text>} />} wideOnly="Tabellen richtest du am Computer ein.">
          <Section title="Felder">
            <Text>Name, Firma, E-Mail</Text>
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
