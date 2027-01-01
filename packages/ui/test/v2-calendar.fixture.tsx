import { createSignal, onMount, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Calendar, type CalendarEvent, SegmentedControl, Select } from "../src/v2";

const events: CalendarEvent[] = [
  { id: "all", start: "2026-12-17", title: "Werkstatt", icon: "tools", tone: "amber" },
  { id: "link", start: "2026-12-17T07:15Z", title: "Abholung beim Lindenhof in Ulm", icon: "truck", href: "#order", tone: "emerald" },
  // one day with the three kinds of entries; the delivery only belongs to its day
  { id: "early", start: "2026-12-03T07:00", title: "Frühdienst", icon: "sun" },
  { id: "delivery", start: "2026-12-03", allDay: false, title: "Lieferung", icon: "package", tone: "violet" },
  { id: "fair", start: "2026-12-03", title: "Messe", icon: "building-store" },
  ...[9, 10, 11, 12, 13].map((hour) => ({
    id: String(hour),
    start: `2026-12-17T${String(hour).padStart(2, "0")}:15`,
    title: `Termin ${hour}`,
  })),
];

export const Fixture = () => {
  const [month, setMonth] = createSignal("2026-12");
  const [snapshot, setSnapshot] = createSignal(events);
  const [picked, setPicked] = createSignal("");
  const [selected, setSelected] = createSignal<string>();
  // a test swaps the action for controls that are no buttons
  const [choices, setChoices] = createSignal(false);
  onMount(() => window.addEventListener("k2-choices", () => setChoices(true)));
  return (
    <LocaleProvider locale="de">
      <Calendar
        month={month()}
        onMonthChange={setMonth}
        timeZone="Europe/Berlin"
        today="2026-12-15"
        events={snapshot()}
        selected={selected()}
        onDayActivate={setPicked}
        onEventActivate={(event) => {
          setSelected(event.id);
          setSnapshot((items) => items.map((item) => ({ ...item, title: item.id === event.id ? "Geöffnet" : item.title })));
        }}
        empty="Nichts geplant"
        renderEvent={(event) =>
          event.id === "delivery" ? (
            <>
              {event.title}
              <br />
              Lindenhof
            </>
          ) : (
            event.title
          )
        }
        toolbar={
          <Show
            when={choices()}
            fallback={
              <Button icon="truck" onClick={() => setPicked("list")}>
                Neuer Termin
              </Button>
            }
          >
            <Select label="Kalender" options={[{ value: "all", label: "Alle Kalender" }]} value="all" onChange={() => {}} />
            <SegmentedControl
              label="Art"
              options={[
                { value: "all", label: "Alle" },
                { value: "deliveries", label: "Lieferungen" },
                { value: "dates", label: "Termine" },
              ]}
              value="all"
              onChange={() => {}}
            />
          </Show>
        }
      />
      <output>{picked()}</output>
    </LocaleProvider>
  );
};
