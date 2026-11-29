import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, collapsibleSidebar, Nav, navFace, Pane, Section, Text, Workspace } from "../src/v2";

// A sidebar the person can put away (Workspace sidebarCollapse) and a mailbox of a person in it (Nav item face):
// the page holds whether the sidebar is away, as it would in a setting, so a reload shows the same; what it was told
// lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Collapsed?: boolean[];
  }
}

window.__k2Collapsed = [];
const [collapsed, setCollapsed] = createSignal(false);

const root = document.getElementById("root");
if (!root) throw new Error("nav-collapse: #root is missing");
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
      sidebarCollapse={collapsibleSidebar({
        collapsed: collapsed(),
        onChange: (next) => {
          window.__k2Collapsed?.push(next);
          setCollapsed(next);
        },
      })}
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
