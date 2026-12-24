import { Band, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Band, {
  lead: "Makes one statement stand out across the full width of a pane.",
  start: { text: "The next bill is due on 15 December.", detail: "About €180.00 for 10 devices.", tinted: true, tone: "note" },
  options: ["text", { name: "detail", label: "Second line" }, { name: "tinted", label: "Tinted" }, "tone"],
  variants: {
    Note: {},
    Plain: { tinted: false },
    "Your turn": { tone: "yours", text: "Your signature is missing.", detail: "Clara Brandt signed the contract on 2 December." },
    Waiting: { tone: "warn", text: "2 devices still need an update.", detail: "Plan the visit before 12 December." },
    Wrong: { tone: "bad", text: "The bank returned the payment.", detail: "The account of Falk & Sons was closed." },
    Assistant: { tone: "ai", text: "Lea asks for a later delivery.", detail: "Summary of 6 emails since Monday." },
    App: { tone: "app", text: "Your order is on its way.", detail: "It arrives on Thursday between 9:00 and 12:00." },
  },
  place: "pane",
  height: 150,
  example: (p) => (
    <Band tone={p.tinted ? p.tone : undefined}>
      <Text type="body" weight="strong">
        {p.text}
      </Text>
      {p.detail && <Text>{p.detail}</Text>}
    </Band>
  ),
});
