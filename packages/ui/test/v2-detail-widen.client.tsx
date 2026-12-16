import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Avatar, Bar, Chip, List, Nav, Pane, Row, Text, Workspace } from "../src/v2";

// A mail app's mailbox whose empty reader gives its place to the list (`detailEmpty widen`): rows of three lines with a
// face, a count, marks and a time. `__k2Open()` opens the reader beside the list and `__k2Close()` closes it again.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Open?: () => void;
    __k2Close?: () => void;
  }
}

const mails = [
  {
    from: "Holzwerk Brandt",
    count: "3",
    subject: "Angebot Eichenplatten – Liefertermin",
    preview: "Guten Tag, die Platten können ab Montag geliefert werden.",
    tag: "Angebot",
    time: "09:42",
  },
  {
    from: "Jonas Hartwig",
    subject: "Frage zur Rechnung 2026-1184",
    preview: "Hallo, auf der Rechnung steht ein anderer Betrag.",
    tag: "Rechnung",
    time: "09:15",
  },
  {
    from: "Stadtwerke Auental",
    subject: "Zählerwechsel am 02.12.",
    preview: "Sehr geehrte Damen und Herren, wir tauschen den Zähler.",
    time: "08:50",
  },
  {
    from: "Petra Lindqvist",
    count: "2",
    subject: "Küche Maß nehmen – Terminvorschlag",
    preview: "Dienstag oder Donnerstag ab 16 Uhr würde passen.",
    time: "gestern",
  },
];

const [open, setOpen] = createSignal(false);
window.__k2Open = () => setOpen(true);
window.__k2Close = () => setOpen(false);

const root = document.getElementById("root");
if (!root) throw new Error("detail-widen: #root is missing");
render(
  () => (
    <Workspace
      detail
      detailEmpty={{ widen: true }}
      sidebar={
        <Nav title="Mail" icon="mail" groups={[{ label: "Postfächer", items: [{ label: "Kontakt", icon: "inbox", current: true }] }]} />
      }
      head={<Bar start={<Text type="lead">Posteingang</Text>} />}
    >
      <Pane.Split>
        <Pane label="Liste" width={{ min: 320, default: 432 }}>
          <List label="Unterhaltungen">
            <For each={mails}>
              {(mail) => (
                <Row
                  href="#mail"
                  select={{ selected: false, active: false, onChange: () => {} }}
                  avatar={{ name: mail.from }}
                  lines={[mail.from, mail.subject, mail.preview]}
                  meta={mail.count}
                  time={mail.time}
                  marks={mail.tag ? <Chip tag>{mail.tag}</Chip> : <Avatar name="Valentin Demo" />}
                />
              )}
            </For>
          </List>
        </Pane>
        <Show when={open()}>
          <Pane label="Nachricht" detail>
            <Text>Die geöffnete Nachricht</Text>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
