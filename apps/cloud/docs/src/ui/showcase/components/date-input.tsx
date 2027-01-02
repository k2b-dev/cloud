import { DateInput, Field } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(DateInput, {
  lead: "A date to type or to pick from a calendar.",
  start: {
    open: false,
    label: "Due date",
    value: "2026-12-15",
    weekday: false,
    hint: false,
    error: false,
    required: false,
    disabled: false,
  },
  options: ["label", "weekday", "hint", "error", "required", "disabled"],
  variants: {
    "Calendar open": { open: true },
    Date: {},
    Empty: { value: "" },
    "With weekday": { weekday: true },
    "With hint": { hint: true },
    Error: { error: true },
    Disabled: { disabled: true },
  },
  opens: "Calendar open",
  place: "field",
  height: 440,
  example: (p) => {
    const [due, setDue] = createSignal(p.value);
    return (
      <Field
        label={p.label}
        required={p.required}
        hint={p.hint ? "We remind the customer three days before." : undefined}
        error={p.error ? "Choose a day after the invoice date." : undefined}
      >
        <DateInput value={due()} onInput={setDue} weekday={p.weekday} placeholder="DD/MM/YYYY" disabled={p.disabled} />
      </Field>
    );
  },
});
