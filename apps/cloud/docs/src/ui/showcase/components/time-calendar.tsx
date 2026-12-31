import { Empty, Menu, TimeCalendar, type TimeCalendarEvent, type TimeCalendarPlace, type TimeCalendarTimes } from "@k2b/ui/v2";
import { createMemo, createSignal } from "solid-js";
import { showcase } from "../showcase";

const start: TimeCalendarEvent[] = [
  { id: "1", title: "Autumn catalogue photos", start: "2026-12-01", end: "2026-12-04", tone: "red", lines: ["Harbour"] },
  { id: "2", title: "Weekly start", start: "2026-12-07T09:00", end: "2026-12-07T09:30", tone: "blue", repeats: true },
  { id: "3", title: "Trade fair", start: "2026-12-08", end: "2026-12-12", tone: "violet", lines: ["Hall 4"] },
  { id: "4", title: "Order the posters", start: "2026-12-09T12:00", kind: "task", tone: "amber" },
  { id: "5", title: "Weekly start", start: "2026-12-14T09:00", end: "2026-12-14T09:30", tone: "blue", repeats: true },
  { id: "6", title: "Book the room", start: "2026-12-15T10:00", kind: "task", tone: "emerald", done: true },
  { id: "7", title: "Compare suppliers", start: "2026-12-17T10:00", end: "2026-12-17T11:15", tone: "amber", lines: ["Small hall"] },
  {
    id: "8",
    title: "Call the printer",
    start: "2026-12-17T11:30",
    end: "2026-12-17T12:00",
    tone: "red",
    flag: { label: "Important", high: true },
  },
  { id: "9", title: "Collect the pallets", start: "2026-12-17T13:30", end: "2026-12-17T14:15", tone: "zinc", lines: ["Ramp 1"] },
  { id: "10", title: "Sketch the stand", start: "2026-12-17T15:00", end: "2026-12-17T17:00", tone: "blue", lines: ["Workshop"] },
  { id: "11", title: "Busy", start: "2026-12-18T09:00", end: "2026-12-18T12:00", busy: true },
  { id: "12", title: "Check the invoice", start: "2026-12-18T14:00", kind: "task", tone: "amber" },
  { id: "13", title: "Lunch with everyone", start: "2026-12-22T12:30", end: "2026-12-22T13:30", tone: "emerald", lines: ["Kitchen"] },
  { id: "14", title: "Closed", start: "2026-12-24", end: "2027-01-04", tone: "zinc" },
  { id: "15", title: "Planning", start: "2027-01-05T10:00", end: "2027-01-05T12:00", tone: "violet", lines: ["Small hall"] },
];

/** The two calendars that the menu in the head chooses from. */
const calendars = ["Events", "Tasks"] as const;

export default showcase(TimeCalendar, {
  lead: "Hours, weeks, months and years in one picture that people zoom and roll through.",
  start: { step: "month", content: "events", card: true, write: true, chooser: false, sunday: false },
  options: [
    {
      name: "step",
      values: {
        day: "Day",
        week: "Week",
        "2weeks": "2 weeks",
        "3weeks": "3 weeks",
        "4weeks": "4 weeks",
        month: "Month",
        year: "Year",
        list: "List",
      },
    },
    { name: "content", values: { events: "Events", none: "None" } },
    { name: "card", label: "Small card on click" },
    { name: "write", label: "May change events" },
    { name: "chooser", label: "Own control in the head" },
    { name: "sunday", label: "Weeks start on Sunday" },
  ],
  variants: {
    Month: {},
    "4 weeks": { step: "4weeks" },
    "3 weeks": { step: "3weeks" },
    "2 weeks": { step: "2weeks" },
    Week: { step: "week" },
    Day: { step: "day" },
    Year: { step: "year" },
    List: { step: "list" },
    "Read only": { write: false },
    "Own control in the head": { chooser: true },
    Empty: { content: "none" },
  },
  defaults: { card: true, write: true },
  place: "pane",
  height: 640,
  example: (p) => {
    const [events, setEvents] = createSignal(start);
    const [open, setOpen] = createSignal<string>();
    const [chosen, setChosen] = createSignal<readonly string[]>(calendars);
    const shown = () => (p.chooser ? events().filter((event) => chosen().includes(event.kind === "task" ? "Tasks" : "Events")) : events());
    let go = 0;
    const place = createMemo(
      (): TimeCalendarPlace => ({
        step:
          p.step === "day"
            ? "day"
            : p.step === "week"
              ? "week"
              : p.step === "2weeks"
                ? "2weeks"
                : p.step === "3weeks"
                  ? "3weeks"
                  : p.step === "4weeks"
                    ? "4weeks"
                    : p.step === "year"
                      ? "year"
                      : p.step === "list"
                        ? "list"
                        : "month",
        date: "2026-12-17",
        go: ++go,
      }),
    );
    const check = async (id: string, done: boolean) => {
      setEvents(events().map((event) => (event.id === id ? { ...event, done } : event)));
    };
    const move = async (id: string, times: TimeCalendarTimes) => {
      setEvents(events().map((event) => (event.id === id ? { ...event, ...times } : event)));
    };
    let added = 0;
    const add = async (event: Omit<TimeCalendarEvent, "id">) => {
      const id = `new ${++added}`;
      setEvents([...events(), { ...event, id }]);
      return { id };
    };
    const remove = (id: string) => setEvents(events().filter((event) => event.id !== id));
    return (
      <TimeCalendar
        events={p.content === "none" ? [] : shown()}
        timeZone="Europe/Berlin"
        now="2026-12-17T10:24"
        weekStart={p.sunday ? 0 : undefined}
        place={place()}
        card={p.card}
        open={open()}
        onOpen={(event) => setOpen(event.id)}
        onCheck={(event, done) => check(event.id, done)}
        onMove={p.write ? (event, times) => move(event.id, times) : undefined}
        onResize={p.write ? (event, times) => move(event.id, times) : undefined}
        onCopy={p.write ? (event, times) => add({ ...event, ...times }) : undefined}
        onCreate={p.write ? add : undefined}
        createKinds={["event", "task"]}
        headControls={
          p.chooser ? (
            <Menu
              icon="filter"
              label={`Choose calendars: ${chosen().length} chosen`}
              marked={chosen().length < calendars.length}
              items={calendars.map((name) => ({
                label: name,
                checked: chosen().includes(name),
                onClick: () => setChosen((all) => (all.includes(name) ? all.filter((other) => other !== name) : [...all, name])),
              }))}
            />
          ) : undefined
        }
        instead={p.chooser ? chosen().length === 0 ? <Empty fill text="No calendar chosen." /> : undefined : undefined}
        eventMenu={
          p.write
            ? (event) => [
                { label: "Open", icon: "arrow-right", onClick: () => setOpen(event.id) },
                { label: "Delete", icon: "trash", danger: true, onClick: () => remove(event.id) },
              ]
            : undefined
        }
      />
    );
  },
});
