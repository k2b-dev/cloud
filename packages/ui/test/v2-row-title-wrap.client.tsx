import { render } from "solid-js/web";
import { List, Menu, Pane, Row, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

// Rows whose title is longer than its line, of long German words (src/v2/row-title-wrap.browser.test.ts): beside a
// quiet note, a time and an end, in rows of one and two lines, and one word wider than the whole row.
const titles = {
  note: "Ersatzteilversorgung für die Datenbankverbindungsüberwachung im Lager Nord und Kühlhaus Süd",
  time: "Gewährleistungsansprüche aus der Lieferung der Hochregallagerbediengeräte vom Dienstag",
  end: "Inbetriebnahmeprotokoll der Brandmeldeanlage und Sprinklerversorgungsleitung im Neubau",
  word: `Datenbankverbindungsüberwachungsdienstausfall${"x".repeat(200)}`,
};
const root = document.getElementById("root");
if (!root) throw new Error("row-title-wrap: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Vorgänge">
        <List label="Vorgänge">
          <Row avatar={{ name: "Felix Thal" }} lines={[titles.note]} meta="12 Positionen" time="11:57" href="#note" />
          <Row mark={{ icon: "truck", color: "#0f766e" }} lines={[titles.time, "Lieferant Hochregal GmbH"]} time="gestern" href="#time" />
          <Row lines={[titles.end]} end={<Menu label="Mehr" items={[{ label: "Öffnen", onClick: () => {} }]} />} />
          <Row lines={[titles.word, "Ein Wort breiter als die Zeile"]} time="11:57" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
