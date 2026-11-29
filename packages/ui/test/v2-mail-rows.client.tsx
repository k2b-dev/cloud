import { render } from "solid-js/web";
import { Avatar, Chip, Icon, List, Pane, Row, Workspace } from "../src/v2";

// A mailbox's list as the approved Mail mockup draws it: rows of three lines led by the sender's face, unread ones
// with a dot in the gutter beside the face, the marks of a row (a tag, an attachment, who it is assigned to) at its end
// between its second and third line, and the open conversation with a stripe at its start.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("mail-rows: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Posteingang">
        <List label="Posteingang">
          <Row
            href="#holzwerk"
            current
            avatar={{ name: "Holzwerk Brandt" }}
            lines={[
              "Holzwerk Brandt",
              "Angebot Eichenplatten – Liefertermin",
              "Guten Tag Frau Solberg, die Platten können wir in KW 49 liefern.",
            ]}
            time="09:42"
            marks={
              <>
                <Chip tag>Angebot</Chip>
                <Icon name="paperclip" />
                <Avatar name="Mira Solberg" />
              </>
            }
          />
          <Row
            href="#hartwig"
            unread
            avatar={{ name: "Jonas Hartwig" }}
            lines={["Jonas Hartwig", "Frage zur Rechnung 2026-1184", "Hallo, auf der Rechnung steht ein anderer Betrag als im Angebot."]}
            time="09:15"
            marks={<Chip tag>Rechnung</Chip>}
          />
          <Row
            href="#auental"
            unread
            avatar={{ name: "Stadtwerke Auental" }}
            lines={[
              "Stadtwerke Auental",
              "Zählerwechsel am 02.12.",
              "Sehr geehrte Damen und Herren, wir tauschen an diesem Tag den Zähler.",
            ]}
            time="08:50"
            marks={
              <>
                <Icon name="clock" />
                bis Mo.
              </>
            }
          />
          <Row
            href="#nordtal"
            avatar={{ name: "Bauhof Nordtal" }}
            lines={["Bauhof Nordtal", "Abholung Altholz", "Der Container steht ab Montag bereit, Abholung nach Anruf."]}
            time="Mi."
          />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
