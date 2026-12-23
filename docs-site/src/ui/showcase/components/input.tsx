import { Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Input, {
  lead: "A line of text to type: a name, an address, a password or a search.",
  start: {
    label: "Project name",
    value: "Website relaunch",
    type: "text",
    placeholder: "Name the project",
    icon: "",
    hint: false,
    error: false,
    mono: false,
    subtle: false,
    disabled: false,
  },
  options: [
    "label",
    { name: "type", values: ["text", "email", "search", "tel", "url", "password"] },
    "placeholder",
    { name: "icon", values: ["search", "mail", "world", "phone"] },
    "hint",
    "error",
    { name: "mono", label: "Monospace" },
    { name: "subtle", label: "Subtle" },
    "disabled",
  ],
  variants: {
    Text: {},
    "Empty with hint": { value: "", hint: true },
    Error: { error: true },
    "With icon": { label: "Email address", value: "lea@example.org", type: "email", icon: "mail" },
    Search: { label: "Search projects", value: "", type: "search", placeholder: "Search projects", icon: "search" },
    Secret: { label: "API key", value: "demo-41b7-9e02-c6f8", type: "password", placeholder: "Paste the key", mono: true },
    Subtle: { subtle: true },
    Disabled: { disabled: true },
  },
  defaults: { type: "text" },
  place: "field",
  height: 260,
  example: (p) => {
    const [value, setValue] = createSignal(p.value);
    const [error, setError] = createSignal(p.error ? "This is already in use." : "");
    return p.type === "search" ? (
      <Input
        label={p.label}
        type="search"
        icon={p.icon}
        placeholder={p.placeholder}
        value={value()}
        onInput={setValue}
        disabled={p.disabled}
      />
    ) : (
      <Field label={p.label} hint={p.hint ? "The whole team sees it." : undefined} error={p.error ? error() : undefined}>
        <Input
          type={p.type}
          variant={p.subtle ? "subtle" : undefined}
          icon={p.icon}
          mono={p.mono}
          reveal={p.type === "password"}
          autocomplete={p.type === "password" ? "off" : undefined}
          placeholder={p.placeholder}
          value={value()}
          onInput={
            p.error
              ? (next) => {
                  setValue(next);
                  setError("");
                }
              : setValue
          }
          disabled={p.disabled}
        />
      </Field>
    );
  },
});
