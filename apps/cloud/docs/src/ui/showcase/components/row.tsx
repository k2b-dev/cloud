import { Button, Chip, List, Menu, Row } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

type Job = { id: string; title: string; customer: string; note: string; due: string; state: "ok" | "warn" | "bad"; status: string };

const jobs: Job[] = [
  {
    id: "j1",
    title: "Repaint the entrance",
    customer: "Haus am Park",
    note: "The colour samples are in the workshop.",
    due: "Today",
    state: "warn",
    status: "Waiting",
  },
  {
    id: "j2",
    title: "Repair the front door",
    customer: "Galerie Spree",
    note: "The new lock arrives on Monday.",
    due: "15 Dec",
    state: "ok",
    status: "On time",
  },
  {
    id: "j3",
    title: "Fit six shelves",
    customer: "Falk & Sons",
    note: "Bring the long drill.",
    due: "8 Dec",
    state: "bad",
    status: "Late",
  },
];

export default showcase(Row, {
  lead: "One entry of a list: up to three lines, with a symbol or a person before them and the details at the end.",
  start: { lines: "2", lead: "icon", time: true, marks: false, action: false, end: false, unread: false, current: false },
  options: [
    { name: "lines", values: { "1": "One", "2": "Two", "3": "Three" } },
    {
      name: "lead",
      label: "Before the text",
      values: { none: "Nothing", icon: "Icon", mark: "Mark", avatar: "Person", state: "State", tick: "Tick" },
    },
    "time",
    "marks",
    "action",
    { name: "end", label: "Menu at the end" },
    { name: "unread", label: "First one unread" },
    { name: "current", label: "First one open" },
  ],
  variants: {
    "Two lines": {},
    "One line": { lines: "1" },
    "Three lines": { lines: "3", lead: "avatar", unread: true },
    Mark: { lead: "mark", marks: true },
    Task: { lines: "1", lead: "tick" },
    State: { lead: "state" },
    Action: { action: true },
    Menu: { lead: "avatar", end: true },
    Open: { current: true },
  },
  place: "pane",
  height: 240,
  example: (p) => {
    const [done, setDone] = createSignal<readonly string[]>(["j2"]);
    return (
      <List label="Jobs">
        <For each={jobs}>
          {(job) => (
            <Row
              lines={p.lines === "1" ? [job.title] : p.lines === "2" ? [job.title, job.customer] : [job.customer, job.title, job.note]}
              icon={p.lead === "icon" ? "tool" : undefined}
              mark={p.lead === "mark" ? { icon: "tool", color: "#0f766e" } : undefined}
              avatar={p.lead === "avatar" ? { name: job.customer } : undefined}
              state={p.lead === "state" ? { status: job.state, label: job.status } : undefined}
              tick={
                p.lead === "tick"
                  ? {
                      done: done().includes(job.id),
                      onChange: (now) => setDone(now ? [...done(), job.id] : done().filter((id) => id !== job.id)),
                    }
                  : undefined
              }
              time={p.time ? job.due : undefined}
              marks={
                p.marks ? (
                  <Chip status={job.state} quiet>
                    {job.status}
                  </Chip>
                ) : undefined
              }
              action={p.action ? { label: "Start", onClick: () => {} } : undefined}
              end={
                p.end ? (
                  <>
                    <Button variant="ghost" icon="pencil" label="Edit" />
                    <Menu
                      label="More actions"
                      items={[
                        { label: "Duplicate", icon: "copy", onClick: () => {} },
                        { label: "Delete", icon: "trash", danger: true, onClick: () => {} },
                      ]}
                    />
                  </>
                ) : undefined
              }
              unread={p.unread && job.id === "j1"}
              current={p.current && job.id === "j1"}
              href={`#${job.id}`}
            />
          )}
        </For>
      </List>
    );
  },
});
