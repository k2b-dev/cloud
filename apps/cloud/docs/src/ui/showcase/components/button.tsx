import { Button } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Button, {
  lead: "Starts an action or leads to another page.",
  start: { text: "Save changes", variant: "primary", icon: "", danger: false, menu: false, pressed: false, busy: false, disabled: false },
  options: ["text", "variant", "icon", "danger", { name: "menu", label: "Opens a menu" }, "pressed", "busy", "disabled"],
  variants: {
    Primary: {},
    Secondary: { text: "Cancel", variant: "secondary" },
    Ghost: { text: "Edit", variant: "ghost", icon: "pencil" },
    Text: { text: "Show all", variant: "text" },
    Assistant: { text: "Draft a reply", variant: "ai", icon: "sparkles" },
    "With icon": { text: "New task", icon: "plus" },
    "Icon only": { text: "", variant: "ghost", icon: "star" },
    Danger: { text: "Delete", variant: "secondary", icon: "trash", danger: true },
    Menu: { text: "Sort by date", variant: "secondary", menu: true },
    Toggle: { text: "Favourite", variant: "secondary", icon: "star", pressed: true },
    Busy: { text: "Saving", busy: true },
    Disabled: { disabled: true },
  },
  defaults: { variant: "secondary" },
  height: 300,
  example: (p) =>
    p.text ? (
      <Button
        variant={p.variant}
        icon={p.icon}
        danger={p.danger}
        menu={p.menu}
        pressed={p.pressed || undefined}
        busy={p.busy}
        disabled={p.disabled}
        reason={p.disabled ? "Nothing has changed yet" : undefined}
      >
        {p.text}
      </Button>
    ) : (
      <Button
        variant={p.variant}
        icon={p.icon || "star"}
        label="Add to favourites"
        danger={p.danger}
        menu={p.menu}
        pressed={p.pressed || undefined}
        busy={p.busy}
        disabled={p.disabled}
        reason={p.disabled ? "Nothing has changed yet" : undefined}
      />
    ),
});
