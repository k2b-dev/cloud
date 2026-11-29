import { render } from "solid-js/web";
import { Band, Pane, Row, Section, Text, Workspace } from "../src/v2";

// Three columns that each end differently: with a section, with a band, with a row. Each starts with a section, whose
// line parts it from what follows; the last thing of each column draws no line under it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("last-line: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane label="Abschnitte" width={{ min: 240, default: 300 }}>
          <Section title="Erster">
            <Text>Ein Absatz.</Text>
          </Section>
          <Section title="Letzter">
            <Text>Der letzte Absatz.</Text>
          </Section>
        </Pane>
        <Pane label="Bänder">
          <Section title="Oben">
            <Text>Ein Absatz.</Text>
          </Section>
          <Band label="Hinweis">
            <Text>Das letzte Band.</Text>
          </Band>
        </Pane>
        <Pane label="Zeilen" width={{ min: 240, default: 300 }}>
          <Section title="Oben">
            <Text>Ein Absatz.</Text>
          </Section>
          <Row lines={["Die letzte Zeile"]} />
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
