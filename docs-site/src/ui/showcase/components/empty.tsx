import { Empty, type EmptyProps, Illustration, type IllustrationName } from "@k2b/ui/v2";
import { showcase } from "../showcase";

// `drawing` names the illustration, so its option offers the names that exist.
export default showcase((_: EmptyProps & { drawing?: IllustrationName }) => null, {
  lead: "Says why there is nothing here and what to do next.",
  start: {
    drawing: "folder",
    title: "",
    text: "Drop files here or {action}.",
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
    "No matches": { drawing: "filter", text: "No orders match these filters. You can {action}.", inline: "clear the filters" },
    "No access": { drawing: "lock", text: "You cannot open this folder, but you can {action}.", inline: "ask Lea Brandt for access" },
    "In a list": { drawing: "inbox", text: "Nothing has arrived today.", inline: "", fill: false },
    "Whole page": {
      drawing: "missing",
      title: "Page not found",
      text: "It may have moved. You can {action}.",
      inline: "go to the start page",
    },
    "With buttons": {
      drawing: "filter",
      text: "No orders from this customer in November.",
      inline: "",
      action: "Clear the filter",
      secondary: "Show all customers",
      fill: false,
    },
    "Closed for now": {
      drawing: "missing",
      text: "The archive is being moved and opens again on Monday at 08:00.",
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
