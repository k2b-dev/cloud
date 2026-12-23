// Recipe: a page for visitors without the Cloud shell (a venue's programme, a public form, a share). The brand stands
// in the head with its colour, the one task is the head's primary (kept on the phone, so nothing floats over a row),
// the status row says what matters today in one statement with toned chips, the programme fills the main column with
// dense rows, and the side column holds the visit: free places as a meter, the way in, the rooms. Every entry carries
// its type colour, the people who host it, its seats as a meter and its state in colour, sign and word. `kiosk`: the
// same page on a wall screen in the foyer, without a task, with what runs now first.

import {
  Avatar,
  Bar,
  Button,
  Chip,
  Facts,
  Failed,
  Inline,
  Notice,
  Pane,
  Progress,
  RecordHead,
  Row,
  Section,
  Table,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { Show } from "solid-js";

const brand = { name: "Linden Court Arts Centre", color: "#9a3412" };
const kinds = {
  reading: { icon: "book-2", color: "#7c3aed", label: "Reading" },
  concert: { icon: "music", color: "#0e7490", label: "Concert" },
  workshop: { icon: "tools", color: "#b45309", label: "Workshop" },
  film: { icon: "movie", color: "#be123c", label: "Film" },
  talk: { icon: "messages", color: "#15803d", label: "Talk" },
} as const;
type Kind = keyof typeof kinds;
type Seats = { free: number; of: number };
type Event = { title: string; kind: Kind; time: string; room: string; seats: Seats; host: { name: string; color: string } };

const today: Event[] = [
  {
    title: "Open woodworking session",
    kind: "workshop",
    time: "14:00–17:00",
    room: "Workroom",
    seats: { free: 3, of: 12 },
    host: { name: "Ali Demir", color: "#b45309" },
  },
  {
    title: "City stories: Linden Court 1920–1960",
    kind: "reading",
    time: "18:30–20:00",
    room: "Room 2",
    seats: { free: 12, of: 40 },
    host: { name: "Dr Henrike Vogt", color: "#7c3aed" },
  },
  {
    title: "Evening chamber music – Schubert, Fauré",
    kind: "concert",
    time: "20:00–21:30",
    room: "Great Hall",
    seats: { free: 0, of: 120 },
    host: { name: "Clara White", color: "#0e7490" },
  },
  {
    title: "Short film night: Neighbourhoods",
    kind: "film",
    time: "21:45–23:30",
    room: "Room 1",
    seats: { free: 34, of: 60 },
    host: { name: "Jonas Becker", color: "#be123c" },
  },
];
const week: Event[] = [
  {
    title: "Language café English–Ukrainian",
    kind: "talk",
    time: "Thu 17:00",
    room: "Café",
    seats: { free: 18, of: 25 },
    host: { name: "Olena Koval", color: "#15803d" },
  },
  {
    title: "Children's theatre workshop",
    kind: "workshop",
    time: "Fri 15:30",
    room: "Workroom",
    seats: { free: 2, of: 14 },
    host: { name: "Mara Okafor", color: "#be185d" },
  },
  {
    title: "Jazz session with open stage",
    kind: "concert",
    time: "Fri 20:00",
    room: "Great Hall",
    seats: { free: 61, of: 120 },
    host: { name: "Clara White", color: "#0e7490" },
  },
  {
    title: "Poetry from the neighbourhood",
    kind: "reading",
    time: "Sat 11:00",
    room: "Room 2",
    seats: { free: 22, of: 40 },
    host: { name: "Dr Henrike Vogt", color: "#7c3aed" },
  },
  {
    title: "Documentary: The last baker",
    kind: "film",
    time: "Sat 19:00",
    room: "Room 1",
    seats: { free: 5, of: 60 },
    host: { name: "Jonas Becker", color: "#be123c" },
  },
  // the worst case of a title: long, with a year range at its end
  {
    title: "Neighbourhood talks: Living, working and settling in at Linden Court 1950–2025",
    kind: "talk",
    time: "Sun 11:00",
    room: "Room 2",
    seats: { free: 31, of: 40 },
    host: { name: "Olena Koval", color: "#15803d" },
  },
  {
    title: "Panel: Housing in the district",
    kind: "talk",
    time: "Sun 16:00",
    room: "Great Hall",
    seats: { free: 44, of: 120 },
    host: { name: "Olena Koval", color: "#15803d" },
  },
];

/** A range of numbers (1920–1960) stays on one line when a title wraps: a word joiner after its dash. */
const keepRanges = (text: string) => text.replace(/(\d)–(\d)/g, "$1–\u2060$2");

const few = (seats: Seats) => seats.free > 0 && seats.free <= Math.max(3, seats.of / 10);

/** Beside the meter and its words, the chip names only the state: the free seats stand at the meter already. */
const exceptionChip = (seats: Seats) =>
  seats.free === 0 ? (
    <Chip status="bad" icon="ban">
      Fully booked
    </Chip>
  ) : (
    <Chip status="warn" icon="alert-triangle">
      nearly full
    </Chip>
  );

/** When and where, and on the wall screen what runs now, in its second line. */
const when = (event: Listed, kiosk: boolean) =>
  `${kiosk && event.key === "Today-0" ? `on until ${event.time.split("–")[1]}` : event.time} · ${event.room} · ${kinds[event.kind].label}`;

type Listed = Event & { day: "Today" | "This week"; key: string };
const listed = (events: Event[], day: Listed["day"]): Listed[] => events.map((event, index) => ({ ...event, day, key: `${day}-${index}` }));
const taken = (seats: Seats) => seats.of - seats.free;
/** The state of a meter of seats, as its chip says it: almost full, booked out. */
const load = (seats: Seats) => (seats.free === 0 ? ("bad" as const) : few(seats) ? ("warn" as const) : undefined);

/**
 * The programme as one table grouped by day: the event with when and where, its type as a tag in its colour, who
 * hosts it, how full it is as a meter, and its state. On the phone each event is one row of two lines with its state.
 */
const programme = (events: Listed[], kiosk = false) => (
  <Table
    label="Programme"
    rows={events}
    rowKey={(event) => event.key}
    group={(event) => ({
      key: event.day,
      head: () => <Text weight="strong">{event.day}</Text>,
      count: String(events.filter((other) => other.day === event.day).length),
    })}
    open={() => ({ href: "#appointment" })}
    columns={[
      {
        title: "Event",
        // a long title takes a second line before it is cut: a year range never breaks off in the middle
        wrap: true,
        cell: (event) => ({ lines: [keepRanges(event.title), when(event, kiosk)] }),
      },
      {
        title: "Host",
        width: { fixed: 160 },
        drop: true,
        cell: (event) => (
          <Inline>
            <Avatar name={event.host.name} color={event.host.color} />
            <Text>{event.host.name}</Text>
          </Inline>
        ),
      },
      {
        // the meter and, for the exceptions, their chip: title and seats share the room the host leaves
        title: "Seats",
        cell: (event) => (
          <Inline>
            <Progress
              value={taken(event.seats)}
              of={event.seats.of}
              // booked out, the chip says it: the words would only repeat it
              label={event.seats.free === 0 ? undefined : `${event.seats.free} left`}
              status={load(event.seats)}
            />
            <Show when={load(event.seats)}>{exceptionChip(event.seats)}</Show>
          </Inline>
        ),
      },
    ]}
    phone={(event) => ({
      lines: [keepRanges(event.title), when(event, kiosk)],
      avatar: event.host,
      // the seats read as on the desktop: free seats in words, a chip only for the state
      marks: (
        <>
          <Show when={event.seats.free > 0}>
            <Text muted>{`${event.seats.free} left`}</Text>
          </Show>
          <Show when={load(event.seats)}>{exceptionChip(event.seats)}</Show>
        </>
      ),
    })}
  />
);

type Props = { kiosk?: boolean; empty?: boolean; failed?: boolean };

export default function VenueProgramme(props: Props) {
  const events = () => (props.empty ? [] : today);
  const free = () => events().reduce((sum, event) => sum + event.seats.free, 0);
  const seats = () => events().reduce((sum, event) => sum + event.seats.of, 0);
  const shown = () => [...events(), ...week];
  const full = () => shown().filter((event) => event.seats.free === 0).length;
  const almost = () => shown().filter((event) => few(event.seats)).length;
  return (
    <Workspace
      head={
        <Bar
          start={<RecordHead name={brand.name} avatar={{ name: brand.name, initials: "KL", color: brand.color }} />}
          end={
            props.kiosk ? (
              <Text type="meta">Wednesday, 26 November · updates every minute</Text>
            ) : (
              // words only: with the brand it stays one row on a phone
              <Button variant="primary" href="#reserve" keep>
                Reserve
              </Button>
            )
          }
        />
      }
    >
      <Pane.Split>
        <Pane
          label="Programme"
          status={
            <Bar
              start={
                <Inline>
                  {/* the statement names its reference, and its chips count the rows the list shows */}
                  <Text weight="strong">Until Sunday</Text>
                  <Show when={almost() > 0}>
                    <Chip status="warn" icon="alert-triangle">{`${almost()} nearly full`}</Chip>
                  </Show>
                  <Show when={full() > 0}>
                    <Chip status="bad" icon="ban">{`${full()} fully booked`}</Chip>
                  </Show>
                </Inline>
              }
            />
          }
        >
          <Show
            when={!props.failed}
            fallback={<Failed text="The programme could not be loaded. You can still reserve seats." onRetry={() => {}} />}
          >
            <Show when={events().length === 0}>
              <Notice tone="note" icon="calendar-off">
                No events today. This week's programme is below.
              </Notice>
            </Show>
            {programme([...listed(events(), "Today"), ...listed(week, "This week")], props.kiosk)}
          </Show>
        </Pane>
        <Pane side label="Your visit" width={{ fixed: 360 }}>
          <Section title="Seats today">
            <Row
              lines={[`${free()} of ${seats()} left`, "across all events"]}
              end={<Progress value={seats() - free()} of={seats() || 1} />}
            />
          </Section>
          <Section title="Getting in">
            <Facts
              items={[
                { label: "Doors open", value: "30 min before the start" },
                { label: "Received", value: "4 Linden Street, through the courtyard" },
                { label: "Box office", value: "from 13:30, card only" },
              ]}
            />
          </Section>
          <Section title="Accessibility">
            <Text>All rooms have step-free access through the courtyard. The Great Hall has a hearing loop.</Text>
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}

export const states = {
  kiosk: () => <VenueProgramme kiosk />,
  empty: () => <VenueProgramme empty />,
  failed: () => <VenueProgramme failed />,
};
