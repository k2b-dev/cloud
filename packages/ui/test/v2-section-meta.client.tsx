import { render } from "solid-js/web";
import { Pane, Row, Section, Workspace } from "../src/v2";

// A day list's sections as the approved Spaces mockup heads them (Section meta): "Today 5 Mon 30 Nov", the day after
// the count; a long note with a deed at the end gives way before the deed.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("section-meta: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="My work">
        <Section title="Today" count={5} meta="Mon 30 Nov">
          <Row lines={["Weekly planning"]} />
        </Section>
        <Section
          title="This week"
          count={4}
          meta="Tue 1 Dec to Sun 6 Dec, with the trade fair setup and the partner day"
          actions={[{ label: "Show all", icon: "list" }]}
        >
          <Row lines={["Book rooms for the offsite"]} />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
