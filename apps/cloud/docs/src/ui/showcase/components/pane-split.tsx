import { Bar, Button, Facts, List, Pane, Row, Section, Text } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { showcase } from "../showcase";

const customers = [
  { id: "falk", name: "Falk & Sons", city: "Leeds", contact: "Peter Falk", orders: 14, since: "March 2021" },
  { id: "galerie", name: "Galerie Spree", city: "Berlin", contact: "Lena Weber", orders: 6, since: "June 2023" },
  { id: "park", name: "Haus am Park", city: "Hamburg", contact: "Clara Brandt", orders: 21, since: "January 2019" },
  { id: "northwind", name: "Northwind", city: "Bristol", contact: "Tom Adler", orders: 3, since: "October 2026" },
];

export default showcase(Pane.Split, {
  lead: "Puts panes side by side, such as a list and the entry that is open. On the phone the open entry takes the page.",
  start: { open: true, wide: false, side: false },
  options: [
    { name: "open", label: "An entry is open" },
    { name: "wide", label: "Wider list" },
    { name: "side", label: "Third column" },
  ],
  variants: {
    "List and detail": {},
    "Nothing open": { open: false },
    "Wider list": { wide: true },
    "Three columns": { side: true },
  },
  place: "pane",
  height: 380,
  example: (p) => {
    const [open, setOpen] = createSignal<string | undefined>(p.open ? "galerie" : undefined);
    const customer = () => customers.find((each) => each.id === open());
    return (
      <Pane.Split>
        <Pane label="Customers" width={p.wide ? { min: 280, default: 400 } : { min: 220, default: 280 }}>
          <List label="Customers">
            <For each={customers}>
              {(each) => (
                <Row lines={[each.name, each.city]} icon="building" current={each.id === open()} onOpen={() => setOpen(each.id)} />
              )}
            </For>
          </List>
        </Pane>
        <Show when={customer()}>
          {(each) => (
            <Pane
              detail
              label={each().name}
              back={{ label: "Customers", onClick: () => setOpen(undefined) }}
              head={
                <Bar
                  start={<Text type="lead">{each().name}</Text>}
                  end={<Button variant="ghost" icon="x" label="Close" closes onClick={() => setOpen(undefined)} />}
                />
              }
            >
              <Section title="Details">
                <Facts
                  items={[
                    { label: "Contact", value: each().contact },
                    { label: "City", value: each().city },
                    { label: "Customer since", value: each().since },
                  ]}
                />
              </Section>
            </Pane>
          )}
        </Show>
        {p.side && (
          <Show when={customer()}>
            {(each) => (
              <Pane side label="Figures" width={{ min: 180, default: 220 }}>
                <Section title="Figures">
                  <Facts items={[{ label: "Orders", value: each().orders }]} />
                </Section>
              </Pane>
            )}
          </Show>
        )}
      </Pane.Split>
    );
  },
});
