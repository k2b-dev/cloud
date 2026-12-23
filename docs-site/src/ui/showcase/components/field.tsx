import { Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Field, {
  lead: "Gives a control its label, its hint and its error.",
  start: { label: "Display name", value: "Lea Brandt", hint: true, error: false, optional: "", required: false, action: false, row: false },
  options: ["label", "hint", "error", "optional", "required", { name: "action", label: "Action" }, { name: "row", label: "Side by side" }],
  variants: {
    "With hint": {},
    Error: { value: "", error: true, required: true },
    Optional: { label: "Phone number", value: "", hint: false, optional: "optional" },
    "With action": { label: "Sender", value: "Northwind Support", hint: false, action: true },
    "Side by side": { label: "Name", hint: false, row: true },
  },
  place: "field",
  height: 240,
  example: (p) => {
    const [name, setName] = createSignal(p.value);
    const [role, setRole] = createSignal("Editor");
    return p.row ? (
      <Field.Row>
        <Field
          label={p.label}
          hint={p.hint ? "Shown next to your comments." : undefined}
          error={p.error ? "Enter a name." : undefined}
          optional={p.optional}
          required={p.required}
        >
          <Input value={name()} onInput={setName} />
        </Field>
        <Field label="Role">
          <Input value={role()} onInput={setRole} />
        </Field>
      </Field.Row>
    ) : (
      <Field
        label={p.label}
        hint={p.hint ? "Shown next to your comments." : undefined}
        error={p.error ? "Enter a name." : undefined}
        optional={p.optional}
        required={p.required}
        action={p.action ? { label: "Reset to default", onClick: () => setName("Northwind") } : undefined}
      >
        <Input value={name()} onInput={setName} />
      </Field>
    );
  },
});
