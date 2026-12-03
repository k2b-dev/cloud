import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Avatar, Bar, Button, Chip, Inline, Input, List, Notice, Pane, Row, StatusRow, Text, Workspace } from "../src/v2";

// A reader beside its list that is what the page prints (`Pane print`): its head's title, its state, a line in the
// app's colour, a notice, a field and 40 rows, longer than the screen, with buttons, a chip that only acts and a way
// back. `window.__k2Print(on)` sets `print`; it starts set.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Print?: (on: boolean) => void;
  }
}

const [print, setPrint] = createSignal(true);
window.__k2Print = setPrint;

const root = document.getElementById("root");
if (!root) throw new Error("print: #root is missing");
render(
  () => (
    <Workspace detail head={<Bar start={<Text type="lead">Mail</Text>} />}>
      <Pane.Split>
        <Pane label="Posteingang" status={<StatusRow lead="7 ungelesen" />}>
          <List label="Posteingang">
            <Row lines={["Holzwerk Brandt", "Angebot Eichenplatten"]} href="#a" current />
            <Row lines={["Spedition Falk", "Lieferavis 4471"]} href="#b" />
          </List>
        </Pane>
        <Pane
          detail
          print={print()}
          label="Angebot Eichenplatten"
          back={{ label: "Posteingang", href: "#" }}
          head={
            <Bar
              start={<Text type="lead">Angebot Eichenplatten – Liefertermin</Text>}
              end={
                <>
                  <Button icon="check">Erledigt</Button>
                  <Button variant="ghost" icon="x" label="Schließen" href="#" closes />
                </>
              }
            />
          }
          status={
            <Bar
              start={
                <Inline>
                  <Avatar name="Mira Solberg" />
                  <Text type="meta">40 Nachrichten</Text>
                  <Chip status="ok">Erledigt</Chip>
                  <Chip icon="plus" onClick={() => undefined}>
                    Tag
                  </Chip>
                </Inline>
              }
            />
          }
        >
          <Notice tone="note" title="Notiz von Mira">
            Bitte bis Freitag bestellen.
          </Notice>
          <Text tone="app">Lieferung KW 49</Text>
          <Input label="Antwort" value="Danke, wir bestellen." />
          <List label="Nachrichten">
            {Array.from({ length: 40 }, (_, index) => (
              <Row lines={[`Nachricht ${index + 1}`, "Guten Tag, die Platten kommen in KW 49."]} />
            ))}
          </List>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
