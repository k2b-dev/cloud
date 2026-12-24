import { Check, Field } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Check, {
  lead: "One thing to turn on or off in a form, such as an extra or a consent.",
  start: { label: "Send me a copy", checked: true, mixed: false, description: "", error: false, disabled: false },
  options: ["label", "description", { name: "mixed", label: "Some of a group" }, "error", "disabled"],
  variants: {
    Checked: {},
    "Not checked": { checked: false },
    "Some of a group": { label: "All invoices", mixed: true },
    "With description": { label: "Remind the customer", description: "We send an email three days before the due date." },
    Error: { label: "I accept the terms of use", checked: false, error: true },
    Disabled: { disabled: true, description: "Set by your administrator." },
  },
  place: "field",
  height: 220,
  example: (p) => {
    const [checked, setChecked] = createSignal<boolean | "mixed">(p.error ? false : p.mixed ? "mixed" : p.checked);
    return p.error ? (
      <Field error={checked() ? undefined : "Accept the terms to continue."} required>
        <Check label={p.label} description={p.description} checked={checked()} onChange={setChecked} disabled={p.disabled} />
      </Field>
    ) : (
      <Check label={p.label} description={p.description} checked={checked()} onChange={setChecked} disabled={p.disabled} />
    );
  },
});
