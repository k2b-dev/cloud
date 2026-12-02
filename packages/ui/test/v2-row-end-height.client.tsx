import { render } from "solid-js/web";
import { List, Menu, Pane, Row, Workspace } from "../src/v2";

// Rows of two and three lines, each without an end and with one: the "…" of a menu, a time with that "…", and the
// "…" shown on hover. A row with an end is as high as the same row without one. (A deed with its words, Row action,
// keeps the mockup's taller row; primitives.browser.test.ts pins it.)

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const dots = () => <Menu label="Mehr" items={[{ label: "Löschen", icon: "trash", onClick: () => {} }]} />;
const two = ["Angebot Lindqvist", "Entwurf, zuletzt geändert von Ottilie Brandner"] as const;
const three = ["Ottilie Brandner", "Angebot Lindqvist für die Baustelle Nord", "Anbei das Angebot mit den Preisen"] as const;

const root = document.getElementById("root");
if (!root) throw new Error("row-end-height: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Zeilen">
        <List label="Zeilen">
          <Row lines={two} />
          <Row lines={two} end={dots()} />
          <Row lines={two} time="09:14" end={dots()} />
          <Row lines={two} time="09:14" end={dots()} endOnHover />
          <Row lines={three} />
          <Row lines={three} end={dots()} />
          <Row lines={three} time="09:14" end={dots()} />
          <Row lines={three} time="09:14" end={dots()} endOnHover />
          <Row lines={["Ende der Liste"]} />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
