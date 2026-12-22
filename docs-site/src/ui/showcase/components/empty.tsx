import { Empty, type EmptyProps, Illustration, type IllustrationName } from "@k2b/ui/v2";
import { showcase } from "../showcase";

// `drawing` names the illustration, so its option offers the names that exist.
export default showcase((_: EmptyProps & { drawing?: IllustrationName }) => null, {
  lead: "Says why there is nothing here and what to do next.",
  start: {
    drawing: "folder",
    small: false,
    icon: "inbox",
    tone: "",
    title: "This folder is empty",
    text: "Drag files here or {action}.",
    inline: "choose them",
    action: "",
    secondary: "",
    fill: true,
  },
  options: [
    { name: "drawing", label: "Illustration", values: ["folder", "welcome", "calendar", "filter", "search", "lock"] },
    { name: "small", label: "Icon instead" },
    { name: "icon", values: ["inbox", "filter", "tool", "device-desktop"] },
    { name: "tone", values: { "": "None", bad: "bad", warn: "warn", app: "app" } },
    "title",
    "text",
    { name: "inline", label: "Words of the action" },
    { name: "action", label: "Button" },
    "secondary",
    "fill",
  ],
  variants: {
    "Nothing yet": {},
    "No matches": { drawing: "filter", title: "No orders match", text: "Try another date or {action}.", inline: "clear the filters" },
    "No access": { drawing: "lock", title: "You cannot open this folder", text: "You can {action}.", inline: "ask Lea Brandt for access" },
    "In a list": { small: true, icon: "inbox", title: "", text: "Nothing has arrived today.", inline: "", fill: false },
    "With buttons": {
      small: true,
      icon: "filter",
      title: "",
      text: "No orders from this customer in November.",
      inline: "",
      action: "Clear the filter",
      secondary: "Show all customers",
      fill: false,
    },
    "Closed for now": {
      small: true,
      icon: "tool",
      tone: "warn",
      title: "The archive is being moved",
      text: "It opens again on Monday at 08:00.",
      inline: "",
    },
  },
  place: "pane",
  height: 360,
  example: (p) => {
    const act = () => {};
    return p.small ? (
      <Empty
        icon={p.icon || "inbox"}
        tone={p.tone || undefined}
        title={p.title}
        text={p.text}
        inlineAction={p.inline ? { label: p.inline, onClick: act } : undefined}
        action={p.action ? { label: p.action, onClick: act } : undefined}
        secondary={p.secondary ? { label: p.secondary, onClick: act } : undefined}
        fill={p.fill}
      />
    ) : (
      <Empty
        illustration={<Illustration name={p.drawing} />}
        title={p.title}
        text={p.text}
        inlineAction={p.inline ? { label: p.inline, onClick: act } : undefined}
        action={p.action ? { label: p.action, onClick: act } : undefined}
        secondary={p.secondary ? { label: p.secondary, onClick: act } : undefined}
        fill={p.fill}
      />
    );
  },
});
