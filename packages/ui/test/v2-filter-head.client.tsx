import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Chip, FilterBar, HeadSearch, List, ListOrder, Nav, Pane, Path, Row, Workspace } from "../src/v2";
import { defineListQuery, field, type ListQueryStateOf } from "../src/v2/list-query";

// A list whose head holds its filters while none is set, as a space shows its cards: "Status ist Aktiv" is the list's
// scope (a quiet required field), so the head says "41 offen" and no statement; "+ Filter", the order and a quick filter
// ("● 2 fehlgeschlagen") stand in the head's row. Its address decides the case: `?tag=a` sets a filter, `?status=done`
// leaves the scope.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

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
});
type State = ListQueryStateOf<typeof query>;

const Screen = () => {
  const [state, setState] = createSignal<State>(query.parse(location.search).state);
  // `?full`: a sidebar (the list pane under 1200 px, a head row of 48) and a head end of a search, two deeds and "+"
  const full = new URLSearchParams(location.search).has("full");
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
                {new URLSearchParams(location.search).has("link") ? (
                  <Button variant="text" href="#vorlage">
                    Vorlage bearbeiten
                  </Button>
                ) : undefined}
                <ListOrder query={query} state={state()} onChange={setState} />
              </>
            }
            note={new URLSearchParams(location.search).has("note") ? "Aus Aufträge · nächste Nr. A-1043 · geändert von Mira" : undefined}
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

const root = document.getElementById("root");
if (!root) throw new Error("filter head: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Screen />
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
