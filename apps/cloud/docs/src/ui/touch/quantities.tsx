import { Facts, Inline, List, Mark, Row, Section, SectionBody, TileButton, Tiles } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { thumbnail } from "./art";
import { money, products } from "./cafe";
import { Screen, scene } from "./screen";
import { Stepper } from "./stepper";

export default function Quantities() {
  const [goods, set] = createStore(products.slice(0, 4).map((p) => ({ ...p, quantity: 0 })));
  const total = () => money(goods.reduce((sum, p) => sum + p.price * p.quantity, 0));
  const count = () => goods.reduce((sum, p) => sum + p.quantity, 0);
  const add = (i: number) => set(i, "quantity", (n) => n + 1);
  const items = goods.map((item, i) => ({
    title: item.name,
    image: thumbnail(item.kind),
    icon: "coffee",
    key: item.kind,
    meta: money(item.price),
    get kind() {
      return item.quantity ? String(item.quantity) : undefined;
    },
    onOpen: () => add(i),
  }));
  const tiles = scene() === "tiles";
  return (
    <Screen
      title={tiles ? "Tiles" : "Stepper"}
      icon={tiles ? "layout-grid" : "plus-minus"}
      tools={<span aria-live="polite">{count() + " · " + total()}</span>}
      primary={count() ? { label: "Reset", icon: "refresh", onClick: () => set(() => true, "quantity", 0) } : undefined}
    >
      <Show
        when={tiles}
        fallback={
          <List label="Drinks">
            <For each={goods}>
              {(item, index) => (
                <Row
                  lines={[item.name, money(item.price)]}
                  end={<Stepper label={item.name} value={item.quantity} change={(n) => set(index(), "quantity", n)} />}
                />
              )}
            </For>
          </List>
        }
      >
        <Tiles label="Products" variant="media" items={items} />
        <Section title="Quick picks">
          <SectionBody>
            <Inline wrap>
              <For each={goods.slice(0, 2)}>
                {(item, i) => (
                  <TileButton
                    label={"Add " + item.name + " · " + money(item.price)}
                    visual={<Mark image={thumbnail(item.kind)} icon="coffee" />}
                    onClick={() => add(i())}
                  />
                )}
              </For>
            </Inline>
          </SectionBody>
        </Section>
      </Show>
      <Facts
        items={[
          {
            label: "Total",
            get value() {
              return total();
            },
          },
        ]}
      />
    </Screen>
  );
}
