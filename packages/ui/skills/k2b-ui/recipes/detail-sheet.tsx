// Recipe: details beside what they belong to, as a sheet on the phone. A note and its details: a column beside the note
// on a wide screen; on the phone a sheet over the note, which stays in sight (`Pane detail phone="sheet"`).
// The details are open while the address says so; their way back (`back`) is the address without them. Every way to
// close the sheet (a swipe down, a tap on the dimmed note, Escape, the × marked `closes`) takes that way back.
import { Bar, Button, List, Nav, Pane, Row, Section, Text, Workspace } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { createAddress } from "./address";

const headings = ["Steps at dock 2", "Report damage", "Put away", "Suppliers with time slots", "Public holiday exceptions", "Questions"];

type Props = { address?: string };

export default function NoteScreen(props: Props) {
  // the details the address names; the way back is the note's address without them
  const { params, link } = createAddress(props.address, "details=1");
  const back = () => link({ details: undefined });
  return (
    <Workspace
      // the details open beside the note: the sidebar keeps room for them
      detail
      sidebar={
        <Nav
          title="Notebooks"
          icon="notebook"
          groups={[{ items: [{ label: "Goods in", icon: "file-text", current: true, href: "/warehouse/goods-in" }] }]}
        />
      }
      head={
        <Bar
          start={
            <Text type="row" weight="strong">
              Warehouse & logistics
            </Text>
          }
          end={<Button icon="info-circle" label="Details" {...link({ details: "1" })} />}
        />
      }
    >
      <Pane.Split>
        <Pane label="Goods in">
          <Section title="Goods in">
            <Text>Goods in is the first stop in the warehouse. Every delivery is received at dock 2, checked and put away.</Text>
          </Section>
        </Pane>
        <Show when={params().has("details")}>
          <Pane
            detail
            // on the phone a sheet over the note instead of a page of its own
            phone="sheet"
            label="Note details"
            width={{ min: 300, default: 360 }}
            back={{ label: "Note", ...back() }}
            head={
              <Bar
                start={
                  <Text type="row" weight="strong">
                    Goods in
                  </Text>
                }
                // the sheet's close: on the phone it stays, as the way back gives way to it
                end={<Button icon="x" label="Close details" closes {...back()} />}
              />
            }
          >
            <Section title="Contents">
              <List>
                <For each={headings}>{(heading) => <Row lines={[heading]} icon="hash" />}</For>
              </List>
            </Section>
            <Section title="Links">
              <Row
                lines={["Linked from"]}
                icon="arrow-back-up"
                time={
                  <Text href="/warehouse/goods-in/backlinks">
                    250 <Text muted>›</Text>
                  </Text>
                }
              />
              <Row
                lines={["Links to"]}
                icon="arrow-forward-up"
                time={
                  <Text href="/warehouse/goods-in/links">
                    6 <Text muted>›</Text>
                  </Text>
                }
              />
              <Row
                lines={["Attachments"]}
                icon="paperclip"
                time={
                  <Text href="/warehouse/goods-in/files">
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
