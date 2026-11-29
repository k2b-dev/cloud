import { render } from "solid-js/web";
import { List, Pane, Row, Section, Workspace } from "../src/v2";

// Groups of a person's work as the My work mockup draws them: "Überfällig" says that it is late in the colour of
// wrong (`Section tone="bad"`), its count stays quiet; "Heute" is a plain head.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("section-tone: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Meine Arbeit">
        <Section title="Überfällig" count={2} tone="bad">
          <List label="Überfällig">
            <Row icon="circle" lines={["Hallenbuchung für das Frühjahrstreffen bestätigen"]} meta="Do 26." />
            <Row icon="circle" lines={["Unterschriebenen Vertrag an den Caterer schicken"]} meta="Fr 27." />
          </List>
        </Section>
        <Section title="Heute" count={5}>
          <List label="Heute">
            <Row icon="circle" lines={["Wochenplanung"]} meta="09:30" />
          </List>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
