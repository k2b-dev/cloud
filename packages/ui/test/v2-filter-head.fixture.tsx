import { createSignal } from "solid-js";

import { Bar, Button, Canvas, Chip, FilterBar, HeadSearch, List, ListOrder, Menu, Nav, Pane, Path, Row, Workspace } from "../src/v2";
import { defineListQuery, field, type ListQueryStateOf } from "../src/v2/list-query";

// A list whose head holds its filters while none is set, as a space shows its cards: "Status ist Aktiv" is the list's
// scope (a quiet required field), so the head says "41 offen" and no statement; "+ Filter", the order and a quick filter
// ("● 2 fehlgeschlagen") stand in the head's row. Its address decides the case: `?tag=a` sets a filter, `?status=done`
// leaves the scope.

const query = defineListQuery({
  key: "cards",
  fields: {
    status: field.choice({
      label: "Status",
      options: [
        { value: "active", label: "Aktiv" },
        { value: "done", label: "Erledigt" },
      ],
      multiple: false,
      required: "active",
      quiet: true,
      common: true,
    }),
    tag: field.choice({
      label: "Tag",
      options: [
        { value: "a", label: "Werkstatt" },
        { value: "b", label: "Büro" },
      ],
      common: true,
    }),
  },
  sort: { options: { due: { label: "Fällig" }, title: { label: "Titel" } }, default: { field: "due", direction: "asc" } },
  group: { tag: { label: "Tag" } },
});
type State = ListQueryStateOf<typeof query>;

// `?_own`: a list with a grouping of its own, as Spaces had it before (W3, #4671): `groupBy`, by day without a
// parameter, `groupBy=none` for none, and its head words "Nach Tag" beside the menu's label "Termin"
const own = defineListQuery({
  key: "cards-own",
  fields: { tag: query.fields.tag },
  sort: { options: { due: { label: "Fällig" } }, default: { field: "due", direction: "asc" } },
  group: { day: { label: "Termin", head: "Nach Tag" }, tag: { label: "Tag" } },
  groupParam: "groupBy",
  groupDefault: "day",
});

const OwnGroupScreen = (props: { search: string }) => {
  // Back and forward: the FilterBar reads the address again and hands the state on (`onChange`)
  const [state, setState] = createSignal<ListQueryStateOf<typeof own>>(own.parse(props.search).state);
  return (
    <Workspace>
      <Pane
        label="Karten"
        head={<Bar start={<Path label="Ort" items={[{ label: "Werkstatt" }]} />} end={<Button variant="primary">Karte</Button>} />}
        status={
          <FilterBar
            query={own}
            state={state()}
            onChange={setState}
            results="41 offen"
            end={<ListOrder query={own} state={state()} onChange={setState} />}
          />
        }
      >
        <List label="Karten">
          <Row lines={[state().group === undefined ? "ohne Gruppen" : `nach ${state().group}`]} />
        </List>
      </Pane>
    </Workspace>
  );
};

// `?_bare`: a list whose quiet bar is only "Filter" (no count, no order, no quick filter): on the phone it keeps the
// filter's symbol in the head's row and adds no line (coordinator 29.11.)
const bare = defineListQuery({
  key: "cards-bare",
  fields: { tag: query.fields.tag },
  sort: { options: { due: { label: "Fällig" } }, default: { field: "due", direction: "asc" } },
});

const BareScreen = (props: { search: string }) => {
  const [state, setState] = createSignal<ListQueryStateOf<typeof bare>>(bare.parse(props.search).state);
  return (
    <Workspace>
      <Pane
        label="Karten"
        head={<Bar start={<Path label="Ort" items={[{ label: "Werkstatt" }]} />} end={<Button variant="primary">Karte</Button>} />}
        status={<FilterBar query={bare} state={state()} onChange={setState} />}
      >
        <List label="Karten">
          <Row lines={["Hof fegen"]} />
        </List>
      </Pane>
    </Workspace>
  );
};

// `?_inline`: a calendar's own toolbar holds the bar (`inline`, spaces-v2-mockup v7 "6 · Calendar"): "Heute ‹ ›
// November 2026", then "● 3 überfällig · Filter · 43 Einträge · Monat ▾ · Tags" on the one line of the host
const InlineScreen = (props: { search: string }) => {
  const [state, setState] = createSignal<State>(query.parse(props.search).state);
  const [range, setRange] = createSignal("month");
  return (
    <Workspace>
      <Pane label="Kalender" head={<Bar start={<Path label="Ort" items={[{ label: "Werkstatt" }]} />} />}>
        <Canvas label="Kalender" height={120}>
          <div data-host-toolbar="" style={{ display: "flex", "align-items": "center", gap: "8px", padding: "8px 16px" }}>
            <Button>Heute</Button>
            {/* the arrows close together, as the mockup's */}
            <span style={{ display: "flex", "margin-inline": "-6px" }}>
              <Button variant="ghost" icon="chevron-left" label="Zurück" />
              <Button variant="ghost" icon="chevron-right" label="Weiter" />
            </span>
            <strong style={{ "white-space": "nowrap" }}>November 2026</strong>
            <FilterBar
              inline
              query={query}
              state={state()}
              onChange={setState}
              results="43 Einträge"
              quick={
                <Chip status="bad" onClick={() => {}}>
                  3 überfällig
                </Chip>
              }
              display={[
                {
                  title: "Zeitraum",
                  choice: range(),
                  onChoose: setRange,
                  items: [
                    { label: "Monat", value: "month", icon: "calendar-month" },
                    { label: "Woche", value: "week", icon: "calendar-week" },
                  ],
                },
              ]}
              // the host leaves its colour choice out on the phone, as the mockup's calendar does: its line has no room
              end={
                innerWidth >= 768 ? (
                  <Menu
                    variant="text"
                    icon="palette"
                    label="Farbe nach: Tags"
                    items={[{ title: "Farbe nach", items: [{ label: "Tags", value: "tags" }] }]}
                  >
                    Tags
                  </Menu>
                ) : undefined
              }
            />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
};

export const FilterHeadScreen = (props: { search: string }) => {
  if (new URLSearchParams(props.search).has("_own")) return <OwnGroupScreen search={props.search} />;
  if (new URLSearchParams(props.search).has("_bare")) return <BareScreen search={props.search} />;
  if (new URLSearchParams(props.search).has("_inline")) return <InlineScreen search={props.search} />;
  const [state, setState] = createSignal<State>(query.parse(props.search).state);
  // `?full`: a sidebar (the list pane under 1200 px, a head row of 48) and a head end of a search, two deeds and "+"
  const full = new URLSearchParams(props.search).has("full");
  return (
    <Workspace
      sidebar={
        full ? (
          <Nav title="Spaces" icon="layout-kanban" groups={[{ items: [{ label: "Werkstatt", icon: "tool", current: true }] }]} />
        ) : undefined
      }
    >
      <Pane
        label="Karten"
        head={
          <Bar
            start={<Path label="Ort" items={[{ label: "Werkstatt", href: "#werkstatt" }, { label: "Aufträge" }]} />}
            end={
              <>
                {full ? (
                  <>
                    <HeadSearch label="Karten suchen" />
                    <Button variant="ghost" icon="users" label="Mitglieder" />
                    <Button variant="ghost" icon="settings" label="Einstellungen" />
                  </>
                ) : undefined}
                <Button variant="primary" icon="plus">
                  Karte
                </Button>
              </>
            }
          />
        }
        status={
          <FilterBar
            query={query}
            state={state()}
            onChange={setState}
            results="41 offen"
            quick={
              <Chip status="bad" onClick={() => {}}>
                2 fehlgeschlagen
              </Chip>
            }
            end={
              <>
                {/* the note's link is a control: it stands whole in the end, never cut inside the note's words */}
                {new URLSearchParams(props.search).has("link") ? (
                  <Button variant="text" href="#vorlage">
                    Vorlage bearbeiten
                  </Button>
                ) : undefined}
                <ListOrder query={query} state={state()} onChange={setState} />
              </>
            }
            note={new URLSearchParams(props.search).has("note") ? "Aus Aufträge · nächste Nr. A-1043 · geändert von Mira" : undefined}
          />
        }
      >
        <List label="Karten">
          <Row lines={["Kostenvoranschlag Küche"]} />
          <Row lines={["Aufmaß Lindqvist"]} />
        </List>
      </Pane>
    </Workspace>
  );
};
