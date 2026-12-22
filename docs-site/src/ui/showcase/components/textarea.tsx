import { Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Input, {
  lead: "A text of several lines, such as a note or a message. It grows while someone writes.",
  start: {
    label: "Notes",
    value: "At home from 2 pm.\nRing at the side door.",
    placeholder: "Add a note…",
    rows: 2,
    hint: false,
    error: false,
    subtle: false,
    disabled: false,
  },
  options: ["label", "placeholder", { name: "rows", min: 1, max: 8 }, "hint", "error", { name: "subtle", label: "Subtle" }, "disabled"],
  variants: {
    Notes: {},
    Empty: { value: "" },
    "One line at first": { label: "Message", value: "", placeholder: "Write a message…", rows: 1 },
    "Long text": {
      label: "Work done",
      value:
        "Heating inspected on 14 December.\n\nReplaced:\n- expansion vessel\n- safety valve\n- two radiator valves\n\nPressure tested at 3 bar for 30 minutes. No leaks.\n\nThe pump in the basement is loud. The customer wants an offer for a new one.\n\nNext inspection: December 2027.",
    },
    Error: { label: "Reason", placeholder: "Why is it cancelled?", rows: 1, error: true },
    Subtle: { subtle: true },
    Disabled: { disabled: true },
  },
  defaults: { rows: 3 },
  place: "field",
  height: 320,
  example: (p) => {
    const [text, setText] = createSignal(p.error ? "" : p.value);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "The technician sees this before the visit." : undefined}
        error={p.error ? (text().trim() ? undefined : "Write a reason.") : undefined}
      >
        <Input
          multiline
          rows={p.rows}
          variant={p.subtle ? "subtle" : undefined}
          placeholder={p.placeholder}
          value={text()}
          onInput={setText}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
