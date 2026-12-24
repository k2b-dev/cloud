import {
  Bar,
  Button,
  Dialog,
  Empty,
  Facts,
  Illustration,
  List,
  Notice,
  Pane,
  Row,
  Section,
  SegmentedControl,
  Tiles,
  Tools,
} from "@k2b/ui/v2";
import { batch, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { thumbnail } from "./art";
import { Screen, scene } from "./screen";
import { Stepper } from "./stepper";

const euros = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });
export const money = (cents: number) => euros.format(cents / 100);
export const products = [
  { kind: "espresso", name: "Espresso", price: 240 },
  { kind: "latte", name: "Cappuccino", price: 370 },
  { kind: "coffee", name: "Coffee", price: 310 },
  { kind: "tea", name: "Mint tea", price: 350 },
  { kind: "soda", name: "Lemon soda", price: 410 },
  { kind: "water", name: "Water", price: 260 },
  { kind: "croissant", name: "Croissant", price: 290 },
  { kind: "cake", name: "Cheesecake", price: 440 },
  { kind: "cookie", name: "Choc cookie", price: 220 },
];

export default function Cafe() {
  const categoryOptions = ["All", "Drinks", "Bakery"].map((label) => ({ label, value: label }));
  const [category, choose] = createSignal("All");
  const initial = scene() === "order";
  const [stock, update] = createStore(products.map((p, id) => ({ ...p, id, qty: initial ? (id === 1 ? 2 : id === 6 ? 1 : 0) : 0 })));
  const cart = createMemo(() => stock.filter((p) => p.qty > 0));
  const count = () => cart().reduce((sum, p) => sum + p.qty, 0);
  const total = () => money(cart().reduce((sum, p) => sum + p.qty * p.price, 0));
  const [orders, increment] = createSignal(0);
  const [sent, send] = createSignal(false);
  const [review, check] = createSignal<"order" | "clear">();
  const [cartPage, view] = createSignal(false);
  const wide = matchMedia("(min-width:1024px)");
  const [split, columns] = createSignal(wide.matches);
  const sync = () => columns(wide.matches);
  wide.addEventListener("change", sync);
  onCleanup(() => wide.removeEventListener("change", sync));
  const checkout = () => !split() && cartPage();
  const clear = () =>
    batch(() => {
      update(() => true, "qty", 0);
      check(undefined);
      view(false);
    });
  const quantity = (id: number, qty: number) => {
    if (sent() || review()) return;
    update(id, "qty", qty);
    if (!count()) view(false);
  };
  const tiles = stock.map((item) => ({
    title: item.name,
    icon: "coffee",
    image: thumbnail(item.kind),
    key: item.kind,
    get meta() {
      return money(item.price);
    },
    get kind() {
      return item.qty ? item.qty + " in order" : undefined;
    },
    onOpen: () => quantity(item.id, item.qty + 1),
  }));
  const visible = createMemo(() => tiles.filter((_, idx) => category() === "All" || (category() === "Bakery" ? idx >= 6 : idx < 6)));
  const place = () => {
    if (sent() || review() !== "order" || !count()) return;
    batch(() => {
      increment((n) => n + 1);
      send(true);
      check(undefined);
    });
  };
  const Catalog = () => (
    <>
      <Bar start={<SegmentedControl options={categoryOptions} value={category()} label="Category" onChange={choose} />} />
      <Tiles label="Products" variant="media" items={visible()} />
    </>
  );
  const Bill = () => (
    <>
      <Section
        title="Order"
        actions={count() ? [{ label: "Clear order", icon: "trash", danger: true, onClick: () => check("clear") }] : undefined}
      >
        <Show when={count()} fallback={<Empty illustration={<Illustration name="welcome" />} text="Tap a product to add it." />}>
          <List label="Ordered products">
            <For each={cart()}>
              {(p) => (
                <Row
                  lines={[p.name, money(p.price * p.qty)]}
                  strong
                  end={<Stepper label={p.name} value={p.qty} change={(n) => quantity(p.id, n)} />}
                />
              )}
            </For>
          </List>
          <Facts items={[{ label: "Total", value: total() }]} />
        </Show>
      </Section>
    </>
  );
  const primary = () => {
    if (sent() || !count()) return;
    if (!split() && !checkout()) return { label: "View order", icon: "receipt", onClick: () => view(true) };
    return { label: "Place order", icon: "check", onClick: () => check("order") };
  };
  return (
    <Screen
      title={checkout() && !sent() ? "Order" : "Café"}
      icon="coffee"
      primary={primary()}
      accent="#955130"
      back={checkout() && !sent() ? () => view(false) : undefined}
      tools={
        <Show when={!sent() && count()}>
          <span aria-live="polite">{count() + " · " + total()}</span>
        </Show>
      }
    >
      <Show
        when={!sent()}
        fallback={
          <Empty
            fill
            illustration={<Illustration name="welcome" />}
            title="Order received."
            text={"Table 4 · Order " + orders()}
            action={{
              label: "New order",
              icon: "plus",
              onClick: () =>
                batch(() => {
                  clear();
                  choose("All");
                  send(false);
                }),
            }}
          />
        }
      >
        <Show
          when={split()}
          fallback={
            <Show when={checkout()} fallback={<Catalog />}>
              <Bill />
            </Show>
          }
        >
          <Pane.Split>
            <Pane label="Menu">
              <Catalog />
            </Pane>
            <Pane label="Order" width={{ fixed: 364 }}>
              <Bill />
            </Pane>
          </Pane.Split>
        </Show>
      </Show>
      <Dialog
        open={review() === "order"}
        title="Order for table 4"
        onOpenChange={() => check(undefined)}
        foot={
          <Tools>
            <Button onClick={() => check(undefined)}>Back</Button>
            <Button variant="primary" icon="check" onClick={place}>
              Confirm
            </Button>
          </Tools>
        }
      >
        <List label="Order">
          <For each={cart()}>{(p) => <Row lines={[p.qty + " × " + p.name]} end={money(p.price * p.qty)} />}</For>
        </List>
        <Facts items={[{ label: "Total", value: total() }]} />
      </Dialog>
      <Dialog
        open={review() === "clear"}
        title="Clear order?"
        onOpenChange={() => check(undefined)}
        foot={
          <Tools>
            <Button onClick={() => check(undefined)}>Back</Button>
            <Button variant="primary" onClick={clear}>
              Clear
            </Button>
          </Tools>
        }
      >
        <Notice tone="warn">This removes all products from the order.</Notice>
      </Dialog>
    </Screen>
  );
}
