import { render } from "solid-js/web";
import { Hit, List, Pane, Row, Workspace } from "../src/v2";

// A search's hits (Hit) in rows: the same two rows twice, once with their hits marked and once without.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("hit: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Suche">
        <List label="Mit Treffern">
          <Row
            avatar={{ name: "Lieferung KW 49" }}
            lines={[
              <>
                <Hit>Liefer</Hit>ung KW 49
              </>,
              <>
                Nora: Abholung Montag um 7, die <Hit>Liefer</Hit>ung kommt an Rampe 3.
              </>,
            ]}
            time="11:57"
            href="#lieferung"
          />
          <Row
            unread
            meta={2}
            avatar={{ name: "Werkstatt Nord" }}
            lines={[
              "Werkstatt Nord",
              <>
                Lena: an den <Hit>Liefer</Hit>anten?
              </>,
            ]}
            time="11:53"
            href="#werkstatt"
          />
        </List>
        <List label="Ohne Treffer">
          <Row
            avatar={{ name: "Lieferung KW 49" }}
            lines={["Lieferung KW 49", "Nora: Abholung Montag um 7, die Lieferung kommt an Rampe 3."]}
            time="11:57"
            href="#lieferung"
          />
          <Row
            unread
            meta={2}
            avatar={{ name: "Werkstatt Nord" }}
            lines={["Werkstatt Nord", "Lena: an den Lieferanten?"]}
            time="11:53"
            href="#werkstatt"
          />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
