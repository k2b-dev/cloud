import { SplitButton } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(SplitButton, {
  lead: "Starts the usual action at once and offers its alternatives in a menu.",
  start: { open: false, text: "New task", icon: "plus", variant: "primary", busy: false, disabled: false },
  options: ["text", "icon", "variant", "busy", "disabled"],
  variants: {
    Primary: {},
    Secondary: { text: "Send", icon: "send", variant: "secondary" },
    "Without icon": { icon: "", variant: "secondary" },
    Open: { open: true },
    Busy: { text: "Creating", busy: true },
    Disabled: { disabled: true },
  },
  defaults: { variant: "secondary" },
  opens: "Open",
  height: 300,
  example: (p) => (
    <SplitButton
      variant={p.variant}
      label="Other ways to start"
      action={{
        label: p.text,
        icon: p.icon || undefined,
        busy: p.busy || undefined,
        disabled: p.disabled || undefined,
        reason: p.disabled ? "You can only read this project" : undefined,
        onClick: () => {},
      }}
      items={[
        { label: "From a template", icon: "template", onClick: () => {} },
        { label: "From an email", icon: "mail", onClick: () => {} },
        { label: "Import a list", icon: "upload", onClick: () => {} },
      ]}
    />
  ),
});
