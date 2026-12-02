import { render } from "solid-js/web";
import { List, ListGroup, Pane, Row, Workspace } from "../src/v2";

// One list of what happened, grouped by day (ListGroup): "Heute · 20" over today's rows, "Gestern · 31" over
// yesterday's, inside the one list, as the activity of Accounts shows them. The row before "Gestern" opens something
// (positioned): the head still paints over its line.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("list-group: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aktivität">
        <List label="Aktivität">
          <ListGroup label="Heute" count={20} />
          <Row lines={["ada.renz hat das Konto jonas.kern angelegt"]} />
          <Row lines={["felix.thal hat ein Mitglied zu Werkstatt hinzugefügt"]} />
          <Row lines={["lena.hartwig wollte das Passwort von mira.solberg zurücksetzen"]} href="#reset" />
          <ListGroup label="Gestern" count={1284} />
          <Row lines={["felix.thal hat einen API Key von Rechnungs-Import widerrufen"]} />
          <Row lines={["lena.hartwig hat das Konto lena.hartwig bearbeitet"]} />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
