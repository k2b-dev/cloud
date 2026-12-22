import { Field, Select } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const states = ["Draft", "Sent", "Partly paid", "Cancelled", { value: "Paid", label: "Paid", disabled: true }];
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

export default showcase(Select, {
  lead: "One or several choices from a list that opens.",
  start: {
    open: false,
    label: "Status",
    value: "Sent",
    placeholder: "Choose a status",
    multiple: false,
    hint: false,
    error: false,
    subtle: false,
    disabled: false,
  },
  options: ["label", "placeholder", "multiple", "hint", "error", { name: "subtle", label: "Subtle" }, "disabled"],
  variants: {
    "List open": { open: true },
    Chosen: {},
    "Nothing chosen": { value: "" },
    Several: { open: true, label: "Working days", multiple: true },
    "With hint": { hint: true },
    Error: { error: true },
    Subtle: { subtle: true },
    Disabled: { disabled: true },
  },
  opens: "List open",
  place: "field",
  height: 340,
  example: (p) => {
    const [state, setState] = createSignal(p.error ? "" : p.value);
    const [days, setDays] = createSignal<string[]>(["Monday", "Thursday"]);
    return (
      <Field
        label={p.label}
        hint={p.hint ? "“Paid” is set when the money arrives." : undefined}
        error={p.error && !p.multiple ? (state() ? undefined : "Choose a status.") : undefined}
      >
        {p.multiple ? (
          <Select
            multiple
            options={weekdays}
            value={days()}
            onChange={setDays}
            variant={p.subtle ? "subtle" : undefined}
            disabled={p.disabled}
          />
        ) : (
          <Select
            options={states}
            value={state()}
            onChange={setState}
            placeholder={p.placeholder}
            variant={p.subtle ? "subtle" : undefined}
            disabled={p.disabled}
          />
        )}
      </Field>
    );
  },
});
