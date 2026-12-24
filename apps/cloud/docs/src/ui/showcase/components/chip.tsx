import { Chip, Inline } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Chip, {
  lead: "A short label for a state, a tag, an amount or a chosen value.",
  start: { text: "Paid", kind: "status", status: "ok", quiet: false, icon: "", color: "#7c3aed" },
  options: [
    "text",
    {
      name: "kind",
      values: {
        status: "State",
        tag: "Tag",
        plain: "Plain",
        yours: "Waits for you",
        amount: "Amount",
        ai: "Suggestion",
        press: "Can be pressed",
        remove: "Can be removed",
      },
    },
    "status",
    "quiet",
    { name: "color", label: "Tag colour", values: { "#7c3aed": "Violet", "#0e7490": "Cyan", "#c2410c": "Orange" } },
    { name: "icon", values: ["", "check", "clock", "lock", "tag", "filter", "sparkles"] },
  ],
  variants: {
    Good: {},
    Waiting: { text: "Due today", status: "warn" },
    Wrong: { text: "Payment failed", status: "bad" },
    Running: { text: "Importing", status: "running" },
    "Quiet state": { text: "Due today", status: "warn", quiet: true },
    Tag: { text: "Workshop", kind: "tag" },
    "Waits for you": { text: "Your approval", kind: "yours" },
    Amount: { text: "€1,240.00", kind: "amount" },
    Suggestion: { text: "Suggested", kind: "ai", icon: "sparkles" },
    "Can be pressed": { text: "Only mine", kind: "press", icon: "filter" },
    "Can be removed": { kind: "remove" },
  },
  height: 220,
  example: (p) => {
    const [people, setPeople] = createSignal(["Lea Brandt", "Jonas Roth"]);
    const [pressed, setPressed] = createSignal(true);
    return p.kind === "status" ? (
      <Chip status={p.status} quiet={p.quiet} icon={p.icon}>
        {p.text}
      </Chip>
    ) : p.kind === "tag" ? (
      <Chip tag color={p.color} icon={p.icon}>
        {p.text}
      </Chip>
    ) : p.kind === "yours" ? (
      <Chip yours icon={p.icon}>
        {p.text}
      </Chip>
    ) : p.kind === "amount" ? (
      <Chip amount="in">{p.text}</Chip>
    ) : p.kind === "ai" ? (
      <Chip ai icon={p.icon}>
        {p.text}
      </Chip>
    ) : p.kind === "press" ? (
      <Chip pressed={pressed()} onClick={() => setPressed(!pressed())} icon={p.icon}>
        {p.text}
      </Chip>
    ) : p.kind === "remove" ? (
      <Inline wrap>
        <For each={people()}>
          {(name) => <Chip remove={{ name, onClick: () => setPeople(people().filter((person) => person !== name)) }}>{name}</Chip>}
        </For>
      </Inline>
    ) : (
      <Chip icon={p.icon}>{p.text}</Chip>
    );
  },
});
