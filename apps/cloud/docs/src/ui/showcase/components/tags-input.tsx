import { Field, TagsInput } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const labels = ["Design", "Research", "Urgent", "Waiting", "Web"];

export default showcase(TagsInput, {
  lead: "Several short values in one field, each as a chip that can be removed.",
  start: { label: "Labels", filled: true, email: false, limited: false, check: false, error: false, disabled: false },
  options: [
    "label",
    { name: "email", label: "Email addresses" },
    { name: "limited", label: "Up to three" },
    { name: "check", label: "Check at the end" },
    "error",
    "disabled",
  ],
  variants: {
    Labels: {},
    Empty: { filled: false },
    "Email addresses": { label: "Recipients", email: true },
    "Up to three": { limited: true },
    "Check at the end": { check: true },
    Error: { error: true },
    Disabled: { disabled: true },
  },
  place: "field",
  height: 280,
  example: (p) => {
    const [values, setValues] = createSignal<string[]>(
      p.error || p.email || !p.filled ? [] : p.limited || p.check ? ["Web"] : ["Design", "Web"],
    );
    const [saved, setSaved] = createSignal("");
    return (
      <Field
        label={p.label}
        hint={
          p.check
            ? saved()
              ? `Saved: ${saved()}`
              : "The check ends the editing."
            : p.email
              ? "A comma ends an address."
              : p.limited
                ? "Up to three labels."
                : undefined
        }
        error={p.error ? (values().length ? undefined : "Add at least one.") : undefined}
      >
        <TagsInput
          type={p.email ? "email" : undefined}
          value={values()}
          onChange={setValues}
          suggestions={p.email ? undefined : labels}
          placeholder={p.email ? "name@example.org" : "Add a label"}
          max={p.limited ? 3 : undefined}
          onDone={p.check ? () => setSaved(values().join(", ")) : undefined}
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
