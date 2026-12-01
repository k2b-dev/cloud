// Recipe: details beside what they belong to, as a sheet on the phone. A note and its details: a column beside the note
// on a wide screen; on the phone a sheet over the note, which stays in sight (`Pane detail phone="sheet"`).
// The details are open while the address says so; their way back (`back`) is the address without them. Every way to
// close the sheet (a swipe down, a tap on the dimmed note, Escape, the × marked `closes`) takes that way back.
import { Bar, Button, List, Nav, Pane, Row, Section, Text, Workspace } from "@k2b/ui/v2";
import { For, Show } from "solid-js";

const headings = [
  "Ablauf an Rampe 2",
  "Schäden melden",
  "Einlagern",
  "Lieferanten mit Zeitfenster",
  "Sonderfälle an Feiertagen",
  "Rückfragen",
];

type Props = { details?: boolean };

export default function NoteScreen(props: Props) {
  // the details the address names; the way back is the note's address without them
  const details = () => props.details !== false;
  return (
    <Workspace
      // the details open beside the note: the sidebar keeps room for them
      detail
      sidebar={
        <Nav
          title="Notizbücher"
          icon="notebook"
          groups={[{ items: [{ label: "Wareneingang", icon: "file-text", current: true, href: "/lager/wareneingang" }] }]}
        />
      }
      head={
        <Bar
          start={
            <Text type="row" weight="strong">
              Lager & Logistik
            </Text>
          }
          end={<Button icon="info-circle" label="Details" href="/lager/wareneingang?details" />}
        />
      }
    >
      <Pane.Split>
        <Pane label="Wareneingang">
          <Section title="Wareneingang">
            <Text>
              Der Wareneingang ist die erste Station im Lager. Jede Lieferung wird an Rampe 2 angenommen, geprüft und eingelagert.
            </Text>
          </Section>
        </Pane>
        <Show when={details()}>
          <Pane
            detail
            // on the phone a sheet over the note instead of a page of its own
            phone="sheet"
            label="Details zur Notiz"
            width={{ min: 300, default: 360 }}
            back={{ label: "Notiz", href: "/lager/wareneingang" }}
            head={
              <Bar
                start={
                  <Text type="row" weight="strong">
                    Wareneingang
                  </Text>
                }
                // the sheet's close: on the phone it stays, as the way back gives way to it
                end={<Button icon="x" label="Details schließen" closes href="/lager/wareneingang" />}
              />
            }
          >
            <Section title="Inhalt" count={headings.length}>
              <List>
                <For each={headings}>{(heading) => <Row lines={[heading]} icon="hash" />}</For>
              </List>
            </Section>
            <Section title="Verbindungen">
              <Row
                lines={["Verlinkt von"]}
                icon="arrow-back-up"
                time={
                  <Text href="/lager/wareneingang/backlinks">
                    250 <Text muted>›</Text>
                  </Text>
                }
              />
              <Row
                lines={["Verweist auf"]}
                icon="arrow-forward-up"
                time={
                  <Text href="/lager/wareneingang/links">
                    6 <Text muted>›</Text>
                  </Text>
                }
              />
              <Row
                lines={["Anhänge"]}
                icon="paperclip"
                time={
                  <Text href="/lager/wareneingang/files">
                    3 <Text muted>›</Text>
                  </Text>
                }
              />
            </Section>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}
