import { Done, Empty, Illustration, List, Row } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { showcase } from "../showcase";

type Payment = { id: string; from: string; amount: string };

const payments: Payment[] = [
  { id: "p1", from: "Galerie Spree", amount: "€389.50 · 14 Dec" },
  { id: "p2", from: "Henrik Vogel", amount: "€72.00 · 16 Dec" },
];

export default showcase(Done, {
  lead: "A check in the middle of the page: all the work is done.",
  start: { left: false, words: false },
  options: [
    { name: "left", label: "Work left" },
    { name: "words", label: "With words" },
  ],
  variants: {
    Done: {},
    "With words": { words: true },
    "Work left": { left: true },
  },
  place: "pane",
  height: 320,
  example: (p) => {
    const [open, setOpen] = createSignal<Payment[]>(p.left ? payments : []);
    const assign = (done: Payment) => setOpen(open().filter((payment) => payment !== done));
    return (
      <Show
        when={open().length}
        fallback={
          p.words ? (
            <Empty
              illustration={<Illustration name="done" />}
              title="All payments are assigned"
              text="New ones arrive every morning."
              fill
            />
          ) : (
            <Done label="All payments are assigned." />
          )
        }
      >
        <List label="Payments to assign">
          <For each={open()}>
            {(payment) => <Row lines={[payment.from, payment.amount]} action={{ label: "Assign", onClick: () => assign(payment) }} />}
          </For>
        </List>
      </Show>
    );
  },
});
