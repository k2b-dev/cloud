import { Choice, Field } from "@k2b/ui/v2";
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

export default showcase(Choice, {
  lead: "A few options that are all visible, to choose one or several.",
  start: { kind: "one", label: "Delivery", hint: false, error: false, disabled: false },
  options: [
    {
      name: "kind",
      values: { one: "One", people: "People", cards: "Cards", several: "Several", chip: "One of a few chips", chips: "Chips" },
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
    People: { kind: "people", label: "Assigned to" },
    Error: { error: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 260,
  example: (p) => {
    const [delivery, setDelivery] = createSignal(p.error ? "" : "Home delivery");
    const [person, setPerson] = createSignal("Lea Brandt");
    const [template, setTemplate] = createSignal("shop");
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
        {p.kind === "cards" && (
          <Choice name="template" cards options={templates} value={template()} onChange={setTemplate} disabled={p.disabled} />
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
