import { render } from "solid-js/web";
import { List, Menu, Pane, Row, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

// Rows of two lines whose second line holds a code without a break, and one whose second line is a plain sentence,
// with every lead and with a time and an end beside them.
const code = `Rechnung RE-2026-${"0".repeat(240)}123456789`;
const sentence = "Die Lieferung ist da, zwei Kisten sind beschädigt, und die Rechnung listet zwölf Stühle statt zehn.";
const root = document.getElementById("root");
if (!root) throw new Error("row-line-overflow: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Suchergebnisse">
        <List label="Suchergebnisse">
          <Row avatar={{ name: "Felix Thal" }} lines={["Felix Thal", code]} time="11:57" href="#felix" />
          <Row mark={{ icon: "map-pin", color: "#0f766e" }} lines={["Lager Nord", code]} />
          <Row lines={["Ohne Zeichen", code]} end={<Menu label="Mehr" items={[{ label: "Öffnen", onClick: () => {} }]} />} />
          <Row avatar={{ name: "Nora Weber" }} lines={["Nora Weber", sentence]} time="11:57" href="#nora" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
