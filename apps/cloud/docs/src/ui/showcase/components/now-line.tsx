import { List, NowLine, nowIndex, Row } from "@k2b/ui/v2";
import { For } from "solid-js";
import { showcase } from "../showcase";

const appointments = [
  { start: "08:30", title: "Team meeting", place: "Room 2" },
  { start: "10:00", title: "Call with Northwind", place: "Phone" },
  { start: "11:30", title: "Visit from Haus am Park", place: "Showroom" },
  { start: "14:00", title: "Budget review", place: "Room 1" },
  { start: "16:15", title: "Interview", place: "Room 2" },
];
const starts = appointments.map((appointment) => appointment.start);
const row = (appointment: (typeof appointments)[number]) => (
  <Row icon="calendar" lines={[appointment.title, appointment.place]} time={appointment.start} href={`#${appointment.start}`} />
);

export default showcase(NowLine, {
  lead: "Shows where “now” is in a list that is ordered by time.",
  start: { time: "10:40" },
  options: [{ name: "time", label: "Time now", values: ["10:40", "14:20", "17:30"] }],
  variants: {
    "Between two entries": {},
    "Later the same day": { time: "14:20" },
    "After the last entry": { time: "17:30" },
  },
  place: "pane",
  height: 300,
  example: (p) => {
    const next = () => nowIndex(starts, p.time);
    return (
      <List label="Friday, 18 December">
        <For each={appointments.slice(0, next())}>{row}</For>
        <NowLine time={p.time} />
        <For each={appointments.slice(next())}>{row}</For>
      </List>
    );
  },
});
