import { render } from "solid-js/web";
import { List, Pane, Row, Workspace } from "../src/v2";

// Rows whose symbol carries a data colour (Row iconColor): a date of the place "Planung" in its green, one of "Ideen"
// in its violet, a pale yellow that must still stand 3:1 to the surface, a plain symbol without a colour, and a colour
// from data that is no colour (it leaves the symbol quiet).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("row-icon-color: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Heute">
        <List label="Heute">
          <Row icon="calendar-event" iconColor="#2f9e44" lines={["Wochenplanung"]} meta="09:30" />
          <Row icon="calendar-event" iconColor="#7048e8" lines={["Ideenrunde"]} meta="10:00" />
          <Row icon="calendar-event" iconColor="#fde047" lines={["Sommerfest"]} meta="15:00" />
          <Row icon="circle" lines={["Agenda entwerfen"]} meta="12:00" />
          <Row icon="calendar-event" iconColor="red; background: red" lines={["Ungültige Farbe"]} meta="17:00" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
