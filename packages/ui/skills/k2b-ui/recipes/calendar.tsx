// Recipe: a month of appointments in a Pane. The same Calendar shows an agenda in a narrow place.
import { Bar, Button, Calendar, type CalendarEvent, Pane, Text, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";

const events: CalendarEvent[] = [
  { id: "1", start: "2026-12-03T08:30", title: "Lindenhof", icon: "truck", tone: "emerald" },
  { id: "2", start: "2026-12-07", title: "Werkstatt", icon: "tool", tone: "amber" },
  { id: "3", start: "2026-12-10T12:00", title: "Büro Ulm", icon: "package", tone: "violet" },
  { id: "4", start: "2026-12-14T09:30", title: "Galerie Nord", icon: "truck", tone: "emerald" },
  { id: "5", start: "2026-12-17T08:00", title: "Hofladen", icon: "package", tone: "violet" },
  { id: "6", start: "2026-12-17T10:00", title: "Haus am See", icon: "truck", tone: "emerald" },
  { id: "7", start: "2026-12-17T11:30", title: "Rathaus", icon: "truck", tone: "emerald" },
  { id: "8", start: "2026-12-17T14:00", title: "Markthalle", icon: "package", tone: "violet" },
  { id: "9", start: "2026-12-17T16:00", title: "Museum", icon: "truck", tone: "emerald" },
  { id: "10", start: "2026-12-22T13:00", title: "Buchhandlung", icon: "truck", tone: "emerald" },
  { id: "11", start: "2026-12-24", end: "2026-12-27", title: "Geschlossen", icon: "lock", tone: "zinc" },
];

export default function Appointments() {
  const [month, setMonth] = createSignal("2026-12");
  const [deliveries, setDeliveries] = createSignal(false);
  const [selected, setSelected] = createSignal<CalendarEvent>();
  const [day, setDay] = createSignal("");
  return (
    <Workspace head={<Bar start={<Text type="lead">Termine</Text>} end={<Text>{selected()?.title ?? day()}</Text>} />}>
      <Pane label="Termine">
        <Calendar
          month={month()}
          onMonthChange={setMonth}
          timeZone="Europe/Berlin"
          today="2026-12-15"
          events={deliveries() ? events.filter((event) => event.icon === "truck") : events}
          selected={selected()?.id}
          onEventActivate={setSelected}
          onDayActivate={(date) => {
            setSelected(undefined);
            setDay(date);
          }}
          toolbar={
            <Button icon="truck" pressed={deliveries()} onClick={() => setDeliveries(!deliveries())}>
              Nur Lieferungen
            </Button>
          }
          empty="Keine Termine geplant"
        />
      </Pane>
    </Workspace>
  );
}
