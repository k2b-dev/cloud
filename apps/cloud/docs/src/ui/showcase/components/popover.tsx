import { Button, Check, Facts, Field, Input, Popover, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Popover, {
  lead: "Shows more about one thing in a small panel beside its button, or a short hint on hover.",
  start: {
    open: true,
    text: "Northwind",
    icon: "",
    title: "Northwind",
    content: "facts",
    variant: "secondary",
    hint: false,
    disabled: false,
  },
  options: [
    "text",
    "icon",
    "title",
    { name: "content", values: { facts: "Facts", ticks: "Ticks", text: "Text", form: "Field with buttons" } },
    { name: "variant", values: ["secondary", "ghost", "text"] },
    "disabled",
  ],
  variants: {
    Facts: {},
    Ticks: { text: "Columns", icon: "columns", title: "Show columns", content: "ticks" },
    Text: { text: "How is this counted?", title: "", content: "text", variant: "text" },
    Form: { text: "Due", icon: "calendar", title: "Due", content: "form" },
    "Icon only": { text: "", icon: "info-circle", title: "About this figure", content: "text", variant: "ghost" },
    Hint: { hint: true, open: false, text: "Export", icon: "download" },
    Disabled: { disabled: true, open: false },
  },
  opens: "Open",
  height: 320,
  example: (p) => {
    const [due, setDue] = createSignal(true);
    const [owner, setOwner] = createSignal(true);
    const [notes, setNotes] = createSignal(false);
    const [day, setDay] = createSignal("21 December");
    return p.hint ? (
      <Popover tip="Exports the 24 invoices you see">
        <Button icon={p.icon}>{p.text}</Button>
      </Popover>
    ) : (
      <Popover
        icon={p.icon}
        title={p.title}
        variant={p.variant}
        disabled={p.disabled}
        content={
          p.content === "facts" ? (
            <Facts
              items={[
                { label: "Contact", value: "Lea Brandt" },
                { label: "Open invoices", value: "3" },
                { label: "Customer since", value: "March 2021" },
              ]}
            />
          ) : p.content === "ticks" ? (
            <>
              <Check label="Due date" checked={due()} onChange={setDue} />
              <Check label="Owner" checked={owner()} onChange={setOwner} />
              <Check label="Notes" checked={notes()} onChange={setNotes} />
            </>
          ) : p.content === "form" ? (
            <Field label="Date" name="due">
              <Input value={day()} onInput={setDay} />
            </Field>
          ) : (
            <Text>All invoices sent this month, without the ones you cancelled.</Text>
          )
        }
        foot={
          p.content === "form" ? (
            <>
              <Button onClick={() => setDay("")}>Clear</Button>
              <Button variant="primary">Save</Button>
            </>
          ) : undefined
        }
      >
        {p.text}
      </Popover>
    );
  },
});
