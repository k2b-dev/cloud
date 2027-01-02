import { Button, Calendar, type CalendarEvent } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const events: CalendarEvent[] = [
  { id: "1", start: "2026-12-03T08:30", title: "Linden Court", icon: "truck", tone: "emerald" },
  { id: "2", start: "2026-12-07", end: "2026-12-09", title: "Trade fair", icon: "building-store", tone: "amber" },
  { id: "3", start: "2026-12-10T12:00", title: "York office", icon: "users", tone: "violet" },
  { id: "4", start: "2026-12-14T09:30", title: "North Gallery", icon: "truck", tone: "emerald" },
  { id: "5", start: "2026-12-17T08:00", title: "Farm shop", icon: "truck", tone: "emerald" },
  { id: "6", start: "2026-12-17T10:00", title: "Team meeting", icon: "users", tone: "violet" },
  { id: "7", start: "2026-12-17T11:30", title: "Town hall", icon: "truck", tone: "emerald" },
  { id: "8", start: "2026-12-17T14:00", title: "Market hall", icon: "users", tone: "violet" },
  { id: "9", start: "2026-12-17T16:00", title: "Museum", icon: "truck", tone: "emerald" },
  { id: "10", start: "2026-12-22T13:00", title: "Bookshop", icon: "truck", tone: "emerald" },
  { id: "11", start: "2026-12-24", end: "2026-12-27", title: "Closed", icon: "lock", tone: "zinc" },
  // belongs to its day and has no time, unlike "Closed", which lasts all day
  { id: "12", start: "2026-12-17", allDay: false, title: "Stock order due", icon: "package", tone: "blue" },
];
const deliveries = events.filter((event) => event.icon === "truck");

export default showcase(Calendar, {
  lead: "A month of appointments. In a narrow place it becomes a list by day.",
  start: { content: "events", toolbar: false, sunday: false, places: false },
  options: [
    { name: "content", values: { events: "Appointments", none: "None" } },
    { name: "toolbar", label: "Own button" },
    { name: "sunday", label: "Weeks start on Sunday" },
    { name: "places", label: "Own titles" },
  ],
  variants: {
    Month: {},
    "With a filter": { toolbar: true },
    "Weeks from Sunday": { sunday: true },
    Empty: { content: "none" },
  },
  place: "pane",
  height: 640,
  example: (p) => {
    const [month, setMonth] = createSignal("2026-12");
    const [selected, setSelected] = createSignal("4");
    const [only, setOnly] = createSignal(false);
    return (
      <Calendar
        month={month()}
        onMonthChange={setMonth}
        timeZone="Europe/London"
        today="2026-12-15"
        events={p.content === "none" ? [] : only() ? deliveries : events}
        selected={selected()}
        onEventActivate={(event) => setSelected(event.id)}
        onDayActivate={() => setSelected("")}
        weekStart={p.sunday ? 0 : undefined}
        renderEvent={p.places ? (event) => <strong>{event.title}</strong> : undefined}
        toolbar={
          p.toolbar ? (
            <Button icon="truck" pressed={only()} onClick={() => setOnly(!only())}>
              Only deliveries
            </Button>
          ) : undefined
        }
        empty="No appointments"
      />
    );
  },
});
