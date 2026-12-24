import { Dot, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Dot, {
  lead: "A small round sign for a state or for something new.",
  start: { text: "Part paid", status: "warn" },
  options: [
    "text",
    {
      name: "status",
      values: {
        new: "New",
        app: "App",
        ok: "Good",
        warn: "Waiting",
        bad: "Wrong",
        neutral: "Neutral",
        open: "Open",
        running: "Running",
      },
    },
  ],
  variants: {
    Waiting: {},
    Wrong: { text: "Not delivered", status: "bad" },
    New: { text: "New since Monday", status: "new" },
    App: { text: "Kitchen team", status: "app" },
    Good: { text: "Connected", status: "ok" },
    Open: { text: "Not started", status: "open" },
    Running: { text: "Importing", status: "running" },
    "Without words": { text: "", status: "new" },
  },
  height: 220,
  example: (p) =>
    p.text ? (
      <Text>
        <Dot status={p.status} /> {p.text}
      </Text>
    ) : (
      <Dot status={p.status} label="Unread" />
    ),
});
