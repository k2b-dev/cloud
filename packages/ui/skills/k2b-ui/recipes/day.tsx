// Recipe: a person's day across places (my tasks and dates): late first, then today in time order, then the week. One
// row form for tasks and dates; the rows align their columns (a time before the lead, the place with its mark, who
// works on it, an urgency only where it is high). On the phone the time and the place fold into the quiet second line,
// the urgency stays at the end of the title, the people stay out.
import { Avatar, Bar, Button, Chip, List, type ListColumn, Mark, Menu, Nav, Pane, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

// Each place has its colour, so it reads the same in the sidebar and in a row.
const places = {
  planning: { name: "Planung", color: "#2f9e44" },
  fair: { name: "Messe 2026", color: "#e8590c" },
  ideas: { name: "Ideen", color: "#7048e8" },
  office: { name: "Büro", color: "#a16207" },
} as const;
type Place = keyof typeof places;

type Entry = {
  id: string;
  kind: "task" | "date";
  when: string;
  title: string;
  note?: string;
  place: Place;
  people?: string[];
  urgency?: "Dringend" | "Hoch";
};

const late: Entry[] = [
  {
    id: "t1",
    kind: "task",
    when: "Do 26.",
    title: "Hallenbuchung für das Frühjahrstreffen bestätigen",
    note: "In Arbeit · Halle",
    place: "planning",
    people: ["Kim Beispiel", "Robin Beispiel"],
    urgency: "Dringend",
  },
  {
    id: "t2",
    kind: "task",
    when: "Fr 27.",
    title: "Unterschriebenen Vertrag an das Catering senden",
    note: "Wartet",
    place: "fair",
    people: ["Robin Beispiel"],
    urgency: "Hoch",
  },
];
const today: Entry[] = [
  {
    id: "d1",
    kind: "date",
    when: "09:30",
    title: "Wochenplanung",
    note: "bis 10:00 · Raum 2",
    place: "planning",
    people: ["Robin Beispiel", "Kim Beispiel", "Sam Beispiel", "Lee Beispiel"],
  },
  {
    id: "t3",
    kind: "task",
    when: "12:00",
    title: "Agenda für den Partnertag entwerfen",
    note: "In Arbeit · 2/4",
    place: "planning",
    people: ["Robin Beispiel"],
  },
  {
    id: "d2",
    kind: "date",
    when: "14:00",
    title: "Telefonat mit dem Veranstaltungsort",
    note: "bis 14:30 · meet.example.org",
    place: "fair",
    people: ["Robin Beispiel", "Kim Beispiel"],
  },
  {
    id: "t4",
    kind: "task",
    when: "17:00",
    title: "Namensschilder für 120 Gäste bestellen",
    note: "Geplant",
    place: "fair",
    people: ["Robin Beispiel", "Jo Beispiel"],
  },
];
const week: Entry[] = [
  {
    id: "t5",
    kind: "task",
    when: "Di 1.",
    title: "Räume für das Offsite buchen",
    note: "Geplant",
    place: "planning",
    people: ["Robin Beispiel", "Alex Beispiel"],
  },
  {
    id: "d3",
    kind: "date",
    when: "Mi 2.",
    title: "Ideenrunde",
    note: "10:00–11:30 · Atelier",
    place: "ideas",
    people: ["Robin Beispiel", "Kim Beispiel", "Sam Beispiel", "Alex Beispiel", "Lee Beispiel"],
  },
  {
    id: "t6",
    kind: "task",
    when: "Fr 4.",
    title: "Hallenplan für den Stand drucken",
    note: "Offen",
    place: "fair",
    people: ["Robin Beispiel"],
    urgency: "Dringend",
  },
];

// the columns every row of the day shares: the time leads, the people stay out on the phone, the urgency stays there
const columns: readonly ListColumn[] = [
  { key: "when", width: 48, start: true },
  { key: "place", width: 140 },
  { key: "people", width: 84, phone: "drop" },
  { key: "urgency", width: 76, phone: "end" },
];

const more = () => (
  <Menu
    label="Mehr"
    items={[
      { label: "Verschieben", icon: "calendar" },
      { label: "Löschen", icon: "trash", danger: true },
    ]}
  />
);

// `overdue`: the date of a late entry is the warning of its row, in the colour of wrong (Text tone, no CSS of the app)
const row = (entry: Entry, overdue?: boolean): JSX.Element => {
  const place = places[entry.place];
  return (
    <Row
      icon={entry.kind === "date" ? "calendar-event" : "circle"}
      lines={[entry.title]}
      meta={entry.note}
      href={`#${entry.id}`}
      cells={{
        when: overdue ? (
          <Text tone="bad" weight="medium">
            {entry.when}
          </Text>
        ) : (
          entry.when
        ),
        place: (
          <>
            <Mark icon="layout-kanban" color={place.color} />
            {place.name}
          </>
        ),
        people: entry.people ? <Avatar.Stack people={entry.people.map((name) => ({ name }))} /> : undefined,
        urgency: entry.urgency ? (
          <Chip status={entry.urgency === "Dringend" ? "bad" : "warn"} quiet>
            {entry.urgency}
          </Chip>
        ) : undefined,
      }}
      end={more()}
      endOnHover
    />
  );
};

// `free`: a day without anything due.
type Props = { free?: boolean };

export default function MyDay(props: Props) {
  return (
    <Workspace
      sidebar={
        <Nav
          title="Spaces"
          icon="layout-kanban"
          groups={[
            {
              items: [
                { label: "Meine Arbeit", icon: "checkbox", current: true, count: 9 },
                { label: "Kalender", icon: "calendar" },
              ],
            },
            {
              label: "Spaces",
              items: (Object.keys(places) as Place[]).map((key) => ({
                label: places[key].name,
                icon: "layout-kanban",
                color: places[key].color,
              })),
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten"
              items={[
                { label: "Für mich", count: 9, current: true },
                { label: "Heute", count: 4 },
                { label: "Demnächst", count: 23 },
              ]}
            />
          }
          end={
            <Button variant="primary" floats icon="plus">
              Neue Aufgabe
            </Button>
          }
        />
      }
      primary={{ label: "Neue Aufgabe", icon: "plus" }}
    >
      <Pane label="Meine Arbeit">
        {props.free ? null : (
          <Section title="Überfällig" count={late.length}>
            <List label="Überfällig" columns={columns}>
              {late.map((entry) => row(entry, true))}
            </List>
          </Section>
        )}
        <Section title="Heute" count={today.length}>
          <List label="Heute" columns={columns}>
            {today.map((entry) => row(entry))}
          </List>
        </Section>
        <Section title="Diese Woche" count={week.length}>
          <List label="Diese Woche" columns={columns}>
            {week.map((entry) => row(entry))}
          </List>
        </Section>
      </Pane>
    </Workspace>
  );
}

export const states = {
  "Nichts überfällig": () => <MyDay free />,
};
