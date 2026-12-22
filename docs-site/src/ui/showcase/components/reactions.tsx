import { type Reaction, Reactions } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const given: Reaction[] = [
  { key: "👍", emoji: "👍", count: 4, own: true, label: "You, Mira, Jonas and Lea" },
  { key: "🎉", emoji: "🎉", count: 2, label: "Felix and Lea" },
  { key: "👀", emoji: "👀", count: 1, label: "Sam" },
];

export default showcase(Reactions, {
  lead: "Shows who reacted to a message with which emoji, and lets people add their own.",
  start: { open: true, content: "some", add: "search", toggle: true },
  options: [
    { name: "content", values: { some: "Some", none: "None yet" } },
    { name: "add", values: { search: "All emoji", choices: "A few", none: "None" } },
    { name: "toggle", label: "People can react" },
  ],
  variants: {
    "All emoji": {},
    "A few to choose from": { add: "choices" },
    Closed: { open: false },
    "None yet": { open: false, content: "none" },
    "Only to read": { open: false, add: "none", toggle: false },
  },
  opens: "Picker open",
  height: 460,
  example: (p) => {
    const [reactions, setReactions] = createSignal<Reaction[]>(p.content === "some" ? given : []);
    const toggle = (emoji: string) => {
      const known = reactions().find((each) => each.key === emoji);
      if (!known) return setReactions([...reactions(), { key: emoji, emoji, count: 1, own: true, label: "You" }]);
      const next = { ...known, own: !known.own, count: known.count + (known.own ? -1 : 1), label: undefined };
      setReactions(reactions().flatMap((each) => (each !== known ? [each] : next.count ? [next] : [])));
    };
    return (
      <Reactions
        label="Reactions"
        reactions={reactions()}
        onToggle={p.toggle ? toggle : undefined}
        add={
          p.add === "search" ? { onPick: toggle } : p.add === "choices" ? { choices: ["👍", "❤️", "😂", "🎉"], onPick: toggle } : undefined
        }
      />
    );
  },
});
