import { Notice } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Notice, {
  lead: "A band in the page about something people must know or act on.",
  start: {
    tone: "warn",
    title: "Two deliveries wait for your approval",
    meta: "",
    text: "They are sent back on Friday if nobody approves them.",
    action: "Review",
    primary: "",
    ways: false,
    noIcon: false,
    busy: false,
  },
  options: [
    "tone",
    "title",
    "meta",
    "text",
    { name: "action", label: "Quiet action" },
    { name: "primary", label: "Main action" },
    { name: "ways", label: "Several ways out" },
    { name: "noIcon", label: "Without icon" },
    "busy",
  ],
  variants: {
    Warning: {},
    Problem: {
      tone: "bad",
      title: "The scale at gate 2 does not answer",
      text: "Enter weights by hand until it works again.",
      action: "Enter weight",
      primary: "Try again",
    },
    Note: { tone: "note", title: "", text: "The warehouse is closed on 24 December.", action: "" },
    Internal: {
      tone: "neutral",
      title: "Internal note",
      meta: "Lea Brandt, 9 Dec",
      text: "Northwind always pays by the end of the month.",
      action: "",
      noIcon: true,
    },
    Assistant: {
      tone: "ai",
      title: "Summary",
      text: "The customer accepts the new price and asks for delivery before 20 December.",
      action: "Draft a reply",
    },
    "Several ways out": {
      tone: "bad",
      title: "This copy could not be saved",
      text: "Someone else changed the page while you were writing.",
      ways: true,
    },
    "Trying again": { tone: "bad", title: "", text: "The newest messages could not be loaded.", action: "Try again", busy: true },
  },
  place: "pane",
  height: 220,
  example: (p) => {
    const [trying, setTrying] = createSignal(p.busy);
    const act = () => {
      setTrying(true);
      setTimeout(() => setTrying(false), 1500);
    };
    return p.ways ? (
      <Notice
        tone={p.tone}
        icon={p.noIcon ? false : undefined}
        title={p.title}
        meta={p.meta}
        deeds={[
          { label: "Save as a new page", onClick: act, busy: trying() },
          { label: "Copy my text", onClick: act },
          { label: "Show the other version", onClick: act },
          { label: "Discard my copy", danger: true, onClick: act },
        ]}
      >
        {p.text}
      </Notice>
    ) : p.primary ? (
      <Notice
        tone={p.tone}
        icon={p.noIcon ? false : undefined}
        title={p.title}
        meta={p.meta}
        actions={p.action ? [{ label: p.action, onClick: act }] : undefined}
        primary={{ label: p.primary, onClick: act, busy: trying() }}
      >
        {p.text}
      </Notice>
    ) : (
      <Notice
        tone={p.tone}
        icon={p.noIcon ? false : undefined}
        title={p.title}
        meta={p.meta}
        actions={p.action ? [{ label: p.action, onClick: act, busy: trying() }] : undefined}
      >
        {p.text}
      </Notice>
    );
  },
});
