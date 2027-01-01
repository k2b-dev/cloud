import { Choice, Field, Picture } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const deliveries = ["Pick up in the shop", "Home delivery"];
const people = ["Lea Brandt", "Jonas Roth"].map((name) => ({ value: name, label: name, person: { name } }));
const contents = ["Invoices", "Credit notes"];
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map((day) => ({
  value: day,
  label: day,
  short: day.slice(0, 3),
}));
const templates = [
  { value: "blank", label: "Blank", meta: "No tasks" },
  { value: "shop", label: "Shop", meta: "18 tasks" },
];
const invoices = [
  { value: "118", label: "Invoice 118", end: { text: "€64.90 → €84.90", meta: "2 → 3 articles" }, meta: "14 Linden Road, Sampletown" },
  {
    value: "121",
    label: "Invoice 121",
    end: { text: "€1,234.50 → €1,254.50", meta: "12 → 13 articles" },
    meta: { icon: "map-pin", strong: "Different address:", text: "3 Harbour Street, Exampleton" },
  },
  { value: "125", label: "Invoice 125", end: { text: "€12.00 → €32.00", meta: "1 → 2 articles" }, meta: "Pickup" },
];
const slots = [
  { value: "morning", label: "Morning", meta: "8:00 to 12:00" },
  { value: "noon", label: "Noon", meta: "12:00 to 15:00", unavailable: "Fully booked. Choose another time or another day." },
  { value: "evening", label: "Evening", meta: "15:00 to 19:00" },
];
const directions = [
  {
    value: "send",
    label: "Your system sends",
    meta: "A program reports as soon as there is something.",
    picture: () => (
      <>
        <Picture.Sign icon="server-2" />
        <Picture.Arrow from="left" />
        <Picture.Sign icon="chart-bar" color="var(--k2-app)" />
      </>
    ),
  },
  {
    value: "fetch",
    label: "The app fetches",
    meta: "It asks an address at regular intervals.",
    picture: () => (
      <>
        <Picture.Sign icon="server-2" />
        <Picture.Arrow from="right" />
        <Picture.Sign icon="chart-bar" color="var(--k2-app)" corner={<Picture.Seal icon="clock" />} />
      </>
    ),
  },
];

export default showcase(Choice, {
  lead: "A few options that are all visible, to choose one or several.",
  start: { kind: "one", label: "Delivery", hint: false, error: false, disabled: false },
  options: [
    {
      name: "kind",
      values: {
        one: "One",
        people: "People",
        amounts: "With an amount",
        locked: "One not possible",
        cards: "Cards",
        pictures: "Cards with a picture",
        several: "Several",
        chip: "One of a few chips",
        chips: "Chips",
      },
    },
    "label",
    "hint",
    "error",
    "disabled",
  ],
  variants: {
    One: {},
    Several: { kind: "several", label: "Include in the export" },
    Chips: { kind: "chips", label: "Working days" },
    "One chip": { kind: "chip", label: "Template" },
    Cards: { kind: "cards", label: "Template" },
    "With a picture": { kind: "pictures", label: "How does the data arrive?" },
    People: { kind: "people", label: "Assigned to" },
    "With an amount": { kind: "amounts", label: "Move the article to" },
    "One not possible": { kind: "locked", label: "Delivery time" },
    Error: { error: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 420,
  example: (p) => {
    const [delivery, setDelivery] = createSignal(p.error ? "" : "Home delivery");
    const [person, setPerson] = createSignal("Lea Brandt");
    const [invoice, setInvoice] = createSignal("118");
    const [slot, setSlot] = createSignal("morning");
    const [template, setTemplate] = createSignal("shop");
    const [direction, setDirection] = createSignal("send");
    const [start, setStart] = createSignal("Review");
    const [content, setContent] = createSignal<string[]>(["Invoices"]);
    const [days, setDays] = createSignal<string[]>(["Monday", "Tuesday", "Thursday"]);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "You can change this later." : undefined}
        error={p.error && p.kind === "one" ? (delivery() ? undefined : "Choose one of them.") : undefined}
      >
        {p.kind === "one" && (
          <Choice name="delivery" options={deliveries} value={delivery()} onChange={setDelivery} disabled={p.disabled} />
        )}
        {p.kind === "people" && <Choice name="person" options={people} value={person()} onChange={setPerson} disabled={p.disabled} />}
        {p.kind === "amounts" && <Choice name="invoice" options={invoices} value={invoice()} onChange={setInvoice} disabled={p.disabled} />}
        {p.kind === "locked" && <Choice name="slot" options={slots} value={slot()} onChange={setSlot} disabled={p.disabled} />}
        {p.kind === "cards" && (
          <Choice name="template" cards options={templates} value={template()} onChange={setTemplate} disabled={p.disabled} />
        )}
        {p.kind === "pictures" && (
          <Choice
            name="direction"
            cards
            options={directions.map((option) => ({ ...option, picture: option.picture() }))}
            value={direction()}
            onChange={setDirection}
            disabled={p.disabled}
          />
        )}
        {p.kind === "several" && (
          <Choice name="content" multiple options={contents} value={content()} onChange={setContent} disabled={p.disabled} />
        )}
        {p.kind === "chip" && (
          <Choice
            name="start"
            inline
            options={["Blank", "Review", "Call back"]}
            value={start()}
            onChange={setStart}
            disabled={p.disabled}
          />
        )}
        {p.kind === "chips" && (
          <Choice name="days" multiple inline options={weekdays} value={days()} onChange={setDays} disabled={p.disabled} />
        )}
      </Field>
    );
  },
});
