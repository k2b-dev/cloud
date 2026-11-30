import { render } from "solid-js/web";
import { Bar, Nav, navFace, Pane, Section, Text, Workspace } from "../src/v2";

// A mailbox of a person in the sidebar (Nav item face): it leads with their face, as a place of the app leads with
// its symbol.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("nav-face: #root is missing");
render(
  () => (
    <Workspace
      sidebar={
        <Nav
          title="Mail"
          icon="mail"
          groups={[
            {
              items: [
                { label: "Posteingang", icon: "inbox", current: true, count: 12 },
                { label: "Mira Solberg", icon: "user", face: navFace({ name: "Mira Solberg" }), count: 3 },
              ],
            },
          ]}
        />
      }
      head={<Bar start={<Text type="lead">Posteingang</Text>} />}
    >
      <Pane label="Posteingang">
        <Section title="Heute">
          <Text>Drei neue Nachrichten.</Text>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
