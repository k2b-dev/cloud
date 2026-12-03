import { createSignal } from "solid-js";

import { Bar, Button, Chip, FilterBar, HeadSearch, List, ListOrder, Nav, Pane, Path, Row, Tabs, Workspace } from "../src/v2";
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
    prio: field.choice({
      label: "Priorität",
      options: [
        { value: "high", label: "Hoch" },
        { value: "low", label: "Niedrig" },
      ],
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
        head={
          <Bar
            start={
              // `?_bare&tabs`: the views of a list stand in the head, as Accounts' people
              new URLSearchParams(props.search).has("tabs") ? (
                <Tabs
                  label="Ansichten"
                  items={[
                    { label: "Alle", count: 312, href: "#alle", current: true },
                    { label: "Intern", count: 128, href: "#intern" },
                  ]}
                />
              ) : (
                <Path label="Ort" items={[{ label: "Werkstatt" }]} />
              )
            }
            end={<Button variant="primary">Karte</Button>}
          />
        }
        status={<FilterBar query={bare} state={state()} onChange={setState} />}
      >
        <List label="Karten">
          <Row lines={["Hof fegen"]} />
        </List>
      </Pane>
    </Workspace>
  );
};

export const FilterHeadScreen = (props: { search: string }) => {
  if (new URLSearchParams(props.search).has("_own")) return <OwnGroupScreen search={props.search} />;
  if (new URLSearchParams(props.search).has("_bare")) return <BareScreen search={props.search} />;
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
            // `?_off`: nothing to filter now (the list could not be loaded): the bar keeps its place without controls
            off={new URLSearchParams(props.search).has("_off")}
            state={state()}
            onChange={setState}
            results="41 offen"
            quick={
              <Chip status="bad" onClick={() => {}}>
                {new URLSearchParams(props.search).has("crowded")
                  ? "12 fehlgeschlagen · Bitte Verbindung erneut prüfen"
                  : "2 fehlgeschlagen"}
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
