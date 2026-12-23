import { createSignal, Show } from "solid-js";
import { Bar, FilterBar, Input, ListOrder, Pane, StatusRow, Tabs, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const pick = (label: string) => field.choice({ label, multiple: false, options: [{ value: "active", label: "In der Bearbeitung" }] });
const query = defineListQuery({
  key: "stock",
  sort: { options: { name: { label: "Bezeichnung", directions: ["asc", "desc"] } }, default: { field: "name", direction: "asc" } },
  group: { month: { label: "Monat" } },
  search: { label: "Suche" },
  fields: {
    stock: pick("Lagerbestand"),
    price: pick("Verkaufspreis"),
    buyer: pick("Bearbeiter"),
    category: pick("Warengruppe"),
    status: pick("Verfügbarkeit"),
    receipt: pick("Eingangsbeleg"),
  },
});

export const Demo = () => {
  const [state, setState] = createSignal(
    query.parse("?q=Glas&stock=active&price=active&buyer=active&category=active&status=active&receipt=active").state,
  );
  const [view, setView] = createSignal("list");
  return (
    <Workspace head={<Bar start="Waren" />}>
      <Pane
        label="Inventar"
        head={
          <Bar
            start={
              <Tabs
                label="Inventar"
                items={[
                  { label: "Alle", href: "#all", current: true },
                  { label: "Entwürfe", href: "#drafts" },
                ]}
              />
            }
          />
        }
        status={
          <>
            <FilterBar
              search={
                <Input
                  type="search"
                  icon="search"
                  label="Suche"
                  value={state().search ?? ""}
                  onInput={(text) => setState(query.set(state(), "q", text) ?? state())}
                />
              }
              statements="below"
              state={state()}
              query={query}
              history="manual"
              onChange={setState}
              results="623 Artikel"
              end={
                <ListOrder
                  history="manual"
                  grouping={false}
                  sort={view() === "tiles" ? "icon" : false}
                  query={query}
                  state={state()}
                  onChange={setState}
                />
              }
              display={[
                {
                  title: "Darstellung",
                  items: [
                    { value: "list", label: "Liste" },
                    { value: "tiles", label: "Kacheln" },
                  ],
                  choice: view(),
                  onChoose: setView,
                },
              ]}
            />
            <Show when={view() === "list"}>
              <StatusRow lead="Alle Lager erfasst" />
            </Show>
          </>
        }
      >
        <div id="rows" data-sort={state().sort.direction}>
          {view()}
        </div>
      </Pane>
    </Workspace>
  );
};
