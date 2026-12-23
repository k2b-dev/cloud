import { Empty, type EmptyProps, Illustration, type IllustrationName } from "@k2b/ui/v2";
import { showcase } from "../showcase";

// `drawing` names the illustration, so its option offers the names that exist.
export default showcase((_: EmptyProps & { drawing?: IllustrationName }) => null, {
  lead: "Says why there is nothing here and what to do next.",
  start: {
    drawing: "folder",
    title: "This folder is empty",
    text: "Drag files here or {action}.",
    inline: "choose them",
    action: "",
    secondary: "",
    fill: true,
  },
  options: [
    {
      name: "drawing",
      label: "Illustration",
      values: [
        "folder",
        "welcome",
        "calendar",
        "inbox",
        "search",
        "filter",
        "done",
        "preview",
        "upload",
        "missing",
        "lock",
        "offline",
        "error",
      ],
    },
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
    "In a list": { drawing: "inbox", title: "", text: "Nothing has arrived today.", inline: "", fill: false },
    "With buttons": {
      drawing: "filter",
      title: "",
      text: "No orders from this customer in November.",
      inline: "",
      action: "Clear the filter",
      secondary: "Show all customers",
      fill: false,
    },
    "Closed for now": {
      drawing: "missing",
      title: "The archive is being moved",
      text: "It opens again on Monday at 08:00.",
      inline: "",
    },
  },
  place: "pane",
  height: 360,
  example: (p) => {
    const act = () => {};
    return (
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
