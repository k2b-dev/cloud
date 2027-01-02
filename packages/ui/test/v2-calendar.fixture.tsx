import { createSignal, type JSX, Match, onMount, Switch } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Calendar, type CalendarEvent, Menu, PeriodPanel, Popover, SegmentedControl, Select } from "../src/v2";
import { Icon } from "../src/v2/marks";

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

const entries = [{ label: "Liste", onClick: () => {} }];

/** Every shape a button with words takes in a toolbar. */
const buttons: Record<string, () => JSX.Element> = {
  forward: () => (
    <Button icon="truck" forward>
      Neuer Termin
    </Button>
  ),
  text: () => (
    <Button variant="text" icon="truck" forward>
      Neuer Termin
    </Button>
  ),
  reserve: () => (
    <Button icon="truck" reserve={["Gespeichert"]}>
      Neuer Termin
    </Button>
  ),
  menu: () => (
    <Menu icon="eye" items={entries}>
      Ansicht
    </Menu>
  ),
  switches: () => (
    <Menu switches icon="eye" values={["Liste", "Monatsplan"]} items={entries}>
      Liste
    </Menu>
  ),
  popover: () => (
    <Popover icon="filter" content="Alle">
      Filter
    </Popover>
  ),
  own: () => (
    <PeriodPanel
      label="Zeitraum"
      onChange={() => {}}
      trigger={(Trigger) => (
        <Trigger>
          <Icon name="calendar" />
          Zeitraum wählen
        </Trigger>
      )}
    />
  ),
};

export const Fixture = () => {
  const [month, setMonth] = createSignal("2026-12");
  const [snapshot, setSnapshot] = createSignal(events);
  const [picked, setPicked] = createSignal("");
  const [selected, setSelected] = createSignal<string>();
  // a test swaps the action for another content of the toolbar
  const [tool, setTool] = createSignal("action");
  onMount(() => window.addEventListener("k2-tool", (event) => setTool((event as CustomEvent<string>).detail)));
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
          <Switch
            fallback={
              <Button icon="truck" onClick={() => setPicked("list")}>
                Neuer Termin
              </Button>
            }
          >
            <Match when={tool() === "choices"}>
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
            </Match>
            {/* keyed: without it the first of these buttons stays when the test asks for the next one */}
            <Match when={buttons[tool()]} keyed>
              {(button) => button()}
            </Match>
          </Switch>
        }
      />
      <output>{picked()}</output>
    </LocaleProvider>
  );
};
