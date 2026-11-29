import { render } from "solid-js/web";
import { Avatar, Chip, List, type ListColumn, Mark, Menu, Pane, Row, Section, Text, Workspace } from "../src/v2";

// Rows of one list with columns (List columns, Row cells), as a list of the day: a time before the lead, the place of
// each entry (its mark and name), who works on it, and an urgency. On the phone the time and the place fold into the
// second line with the note, the urgency stays at the end of the first line and the people stay out. One row leaves
// its place and people out, one has a long title and a long note, one has no note.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const columns: readonly ListColumn[] = [
  { key: "time", width: 48, start: true },
  { key: "place", width: 140 },
  { key: "people", width: 84, phone: "drop" },
  { key: "urgency", width: 84, phone: "end" },
];

const place = (name: string, color: string) => (
  <>
    <Mark icon="layout-kanban" color={color} />
    {name}
  </>
);
const people = (...names: string[]) => <Avatar.Stack people={names.map((name) => ({ name }))} />;
const dots = () => <Menu label="Mehr" items={[{ label: "Löschen", icon: "trash", onClick: () => {} }]} />;

const root = document.getElementById("root");
if (!root) throw new Error("row-columns: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Meine Arbeit">
        <Section title="Heute" count="4">
          <List label="Heute" columns={columns}>
            <Row
              icon="calendar-event"
              lines={["Wochenplanung"]}
              meta="bis 10:00 · Raum 2"
              href="#planung"
              cells={{ time: "09:30", place: place("Planung", "#2f9e44"), people: people("Kim Beispiel", "Sam Beispiel", "Lee Beispiel") }}
              end={dots()}
              endOnHover
            />
            <Row
              icon="circle"
              lines={["Bestätigung der Hallenbuchung für das Frühjahrstreffen mit allen Teilnehmenden, Gästen und dem Team vom Empfang"]}
              meta="In Arbeit · Halle · 2/4 · zuletzt geändert von Ottilie Brandner"
              href="#halle"
              cells={{
                time: (
                  <Text tone="bad" weight="medium">
                    12:00
                  </Text>
                ),
                place: place("Messe 2026", "#e8590c"),
                people: people("Kim Beispiel"),
                urgency: (
                  <Chip status="bad" quiet>
                    Dringend
                  </Chip>
                ),
              }}
              end={dots()}
              endOnHover
            />
            <Row icon="circle" lines={["Namensschilder bestellen"]} href="#schilder" cells={{ time: "17:00" }} end={dots()} endOnHover />
            <Row
              icon="circle"
              lines={["Rückmeldungen sammeln"]}
              meta="Prüfung"
              href="#rueckmeldungen"
              cells={{
                time: "18:00",
                place: place("Ideen", "#7048e8"),
                urgency: (
                  <Chip status="warn" quiet>
                    Hoch
                  </Chip>
                ),
              }}
              end={dots()}
              endOnHover
            />
          </List>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
