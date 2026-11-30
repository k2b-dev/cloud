import { render } from "solid-js/web";
import { List, Pane, Row, Workspace } from "../src/v2";

// The runs of a workflow as rows (Row state): each leads with the dot of its state instead of a tile, named for
// assistive technology; two lines (the reason, the record), the time at the end. A plain row with a symbol stands in
// the same list, so the titles of both start in one line.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("row-state: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Läufe">
        <List label="Läufe">
          <Row
            state={{ status: "bad", label: "Fehlgeschlagen" }}
            lines={["Kunde ohne Steuernummer", "A-0416 Campus-Café Nord"]}
            time="09:57"
            href="#1"
          />
          <Row
            state={{ status: "warn", label: "Wartet auf Prüfung" }}
            lines={["Rechnung zur Prüfung", "A-0409 Paula Brandt"]}
            time="08:20"
            href="#2"
          />
          <Row state={{ status: "ok", label: "Erfolgreich" }} lines={["Rechnung gestellt", "A-0402 Eva Vogt"]} time="07:43" href="#3" />
          <Row
            state={{ status: "app", label: "Läuft" }}
            lines={["Rechnung wird erzeugt", "A-0417 Holzwerk Brandt"]}
            time="jetzt"
            href="#4"
          />
          <Row icon="bolt" lines={["Ablauf von Hand gestartet", "Jonas Kern"]} time="07:00" href="#5" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
