import { List, ListGroup, Row } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

type Message = { id: string; sender: string; subject: string; preview: string; time: string; day: "Today" | "Yesterday"; unread?: boolean };

const messages: Message[] = [
  {
    id: "m1",
    sender: "Lea Brandt",
    subject: "New dates for the studio",
    preview: "Thursday afternoon works for all of us.",
    time: "10:42",
    day: "Today",
    unread: true,
  },
  {
    id: "m2",
    sender: "Tom Adler",
    subject: "Floor plan, second version",
    preview: "I moved the door to the left wall.",
    time: "09:15",
    day: "Today",
  },
  {
    id: "m3",
    sender: "Nora Lind",
    subject: "Invoice for November",
    preview: "The invoice is attached. Thank you!",
    time: "08:03",
    day: "Today",
  },
  {
    id: "m4",
    sender: "Jonas Roth",
    subject: "Keys for the workshop",
    preview: "You can collect them at the front desk.",
    time: "17:20",
    day: "Yesterday",
  },
  {
    id: "m5",
    sender: "Clara Weber",
    subject: "Photos from the opening",
    preview: "Here are the best forty pictures.",
    time: "11:36",
    day: "Yesterday",
  },
];
const days = ["Today", "Yesterday"] as const;

type Chapter = { id: string; title: string; level: 1 | 2; within?: string };
const chapters: Chapter[] = [
  { id: "plan", title: "Planning", level: 1 },
  { id: "budget", title: "Budget", level: 2, within: "plan" },
  { id: "dates", title: "Dates", level: 2, within: "plan" },
  { id: "build", title: "Building", level: 1 },
  { id: "walls", title: "Walls", level: 2, within: "build" },
  { id: "light", title: "Light", level: 2, within: "build" },
  { id: "opening", title: "Opening", level: 1 },
];

export default showcase(List, {
  lead: "Many things of one kind, one below the other. Each entry reads as text and can open.",
  start: { content: "messages", preview: false, groups: false, select: false, lines: false },
  options: [
    { name: "content", values: { messages: "Messages", levels: "Levels" } },
    { name: "preview", label: "Third line" },
    { name: "groups", label: "Groups" },
    { name: "select", label: "Selection" },
    { name: "lines", label: "Tree lines (Levels)" },
  ],
  variants: {
    Standard: {},
    Groups: { groups: true },
    Selection: { select: true },
    "Three lines": { preview: true },
    Levels: { content: "levels" },
    "Tree lines": { content: "levels", lines: true },
  },
  place: "pane",
  height: 370,
  example: (p) => {
    const [current, setCurrent] = createSignal("m2");
    const [selected, setSelected] = createSignal<readonly string[]>(["m2", "m3"]);
    const [open, setOpen] = createSignal<readonly string[]>(["plan"]);
    const row = (message: Message) => (
      <Row
        avatar={{ name: message.sender }}
        lines={p.preview ? [message.sender, message.subject, message.preview] : [message.sender, message.subject]}
        time={message.time}
        unread={message.unread}
        current={!p.select && message.id === current()}
        onOpen={() => setCurrent(message.id)}
        select={
          p.select
            ? {
                selected: selected().includes(message.id),
                active: selected().length > 0,
                onChange: (on) => setSelected(on ? [...selected(), message.id] : selected().filter((id) => id !== message.id)),
              }
            : undefined
        }
      />
    );
    const rows = () =>
      p.groups ? (
        <For each={days}>
          {(day) => (
            <>
              <ListGroup label={day} count={messages.filter((message) => message.day === day).length} />
              <For each={messages.filter((message) => message.day === day)}>{row}</For>
            </>
          )}
        </For>
      ) : (
        <For each={messages}>{row}</For>
      );
    return p.content === "levels" ? (
      <List
        label="Chapters"
        treeLines={p.lines}
        onExpandedChange={(id, now) => setOpen(now ? [...open(), id] : open().filter((other) => other !== id))}
      >
        <For each={chapters.filter((chapter) => !chapter.within || open().includes(chapter.within))}>
          {(chapter) => (
            <Row
              value={chapter.id}
              level={chapter.level}
              expanded={chapters.some((other) => other.within === chapter.id) ? open().includes(chapter.id) : undefined}
              lines={[chapter.title]}
              current={chapter.id === current()}
              onOpen={() => setCurrent(chapter.id)}
            />
          )}
        </For>
      </List>
    ) : (
      <List label="Messages">{rows()}</List>
    );
  },
});
