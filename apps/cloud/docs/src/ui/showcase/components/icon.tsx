import { Icon, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Icon, {
  lead: "A symbol that says at a glance what the words beside it are about.",
  start: { text: "Private", icon: "lock", tone: "", color: "" },
  options: [
    "text",
    { name: "icon", label: "Name", values: ["lock", "message", "circle-check", "clock", "alert-triangle", "sparkles"] },
    {
      name: "tone",
      values: { "": "Like the text", muted: "Muted", ok: "Good", warn: "Waiting", bad: "Wrong", ai: "Assistant" },
    },
    { name: "color", label: "Own colour", values: { "": "None", "#b45309": "Amber", "#0e7490": "Cyan" } },
  ],
  variants: {
    "With words": {},
    Muted: { text: "3 comments", icon: "message", tone: "muted" },
    Good: { text: "Paid", icon: "circle-check", tone: "ok" },
    Waiting: { text: "Due tomorrow", icon: "clock", tone: "warn" },
    Wrong: { text: "Not delivered", icon: "alert-triangle", tone: "bad" },
    Assistant: { text: "Summary", icon: "sparkles", tone: "ai" },
    "Own colour": { text: "Sunny", icon: "sun", color: "#b45309" },
    "Without words": { text: "" },
  },
  height: 220,
  example: (p) =>
    p.text ? (
      <Text type="body">
        <Icon name={p.icon || "lock"} tone={p.tone || undefined} color={p.color || undefined} /> {p.text}
      </Text>
    ) : (
      <Icon name={p.icon || "lock"} label="Private" tone={p.tone || undefined} color={p.color || undefined} />
    ),
});
