import { render } from "solid-js/web";
import { Avatar, Bar, Menu, Pane, Tabs, Text, Workspace } from "../src/v2";

// A notebook's Book head as W2 builds it (notebooks-v2-book, BookHead): the views as tabs, at the end the face of who
// changed the note last and the worded menu "Ansicht" with its symbol (a note without open comments). On the phone the
// menu gives up its words and chevron as the buttons do: its 62 px were what folded the face at 390.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2HeadMenuPicked?: string;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("head-menu-narrow: #root is missing");
render(
  () => (
    <Workspace
      head={
        <Bar
          start={
            <Tabs
              label="Ansicht"
              items={[
                { label: "Bearbeiten", icon: "pencil", href: "#edit" },
                { label: "Lesen", icon: "eye", href: "#read" },
                { label: "Buch", icon: "book", current: true, href: "#book" },
              ]}
            />
          }
          end={
            <>
              <Avatar name="Kim Beispiel" />
              <Menu
                label="Ansicht"
                icon="adjustments-horizontal"
                items={[{ label: "Volle Breite", checked: false, onClick: () => (window.__k2HeadMenuPicked = "wide") }]}
              >
                Ansicht
              </Menu>
            </>
          }
        />
      }
    >
      <Pane label="Buch">
        <Text>Das Buch.</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
