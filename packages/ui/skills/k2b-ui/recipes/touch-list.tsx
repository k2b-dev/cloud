// Recipe: select people on a touch screen and inspect their details separately.
// Keep the list mounted beside the detail. Back and Close restore the filtered list.
import {
  Bar,
  Button,
  createCollectionSelection,
  Dialog,
  Empty,
  Facts,
  FilterBar,
  Illustration,
  Input,
  List,
  Pane,
  Row,
  SelectionBar,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import { createLocalSearch } from "./address";

const query = defineListQuery({
  key: "persons",
  fields: {
    team: field.choice({
      label: "Team",
      options: ["Design", "Development", "Editorial", "Operations", "Consulting"].map((label) => ({ label, value: label.toLowerCase() })),
    }),
  },
  search: { label: "Search by name" },
  sort: { fixed: { field: "name", direction: "asc", label: "Name" } },
});

const colleagues = (
  [
    ["c12", "Lina Vogt", "Design", "Berlin"],
    ["c25", "Tom Brandt", "Development", "Munich"],
    ["c36", "Lea Jordan", "Editorial", "Vienna"],
    ["c42", "Emil Lorenz", "Operations", "Basel"],
    ["c57", "Marla Klein", "Consulting", "Hamburg"],
    ["c60", "Theo Keller", "Design", "Cologne"],
    ["c72", "Ari Kim", "Development", "Leipzig"],
    ["c84", "Leonie Arendt", "Editorial", "Berlin"],
    ["c93", "Jona May", "Operations", "Munich"],
    ["c95", "Tara Richter", "Consulting", "Vienna"],
    ["c98", "Felix Stein", "Design", "Basel"],
    ["c99", "Farah Amiri", "Development", "Hamburg"],
  ] as const
).map(([id, name, team, office]) => ({ id, name, team, office }));

export default function TeamList(props: { address?: string } = {}) {
  const { params, link, state, search, change, setSearch, clearFilters } = createLocalSearch(query, props.address, "person");
  const filter = () => state().filters.team;
  const [review, showReview] = createSignal(false);
  const people = createMemo(() =>
    colleagues.filter(
      (person) =>
        (!filter() || filter()?.includes(person.team.toLowerCase())) && person.name.toLowerCase().includes(search().trim().toLowerCase()),
    ),
  );
  const detail = () => people().find((person) => person.id === params().get("person"));
  const back = () => link({ person: undefined });
  const selection = createCollectionSelection({
    checklist: true,
    ids: () => people().map((person) => person.id),
    scope: () => ({ key: query.serialize(state()).toString(), total: people().length }),
  });
  return (
    <Workspace touch detail detailEmpty={{ widen: !people().length }}>
      <Pane.Split>
        <Pane
          label="Team"
          status={
            <FilterBar
              query={query}
              state={state()}
              onChange={change}
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  label="Search by name"
                  placeholder="Search by name"
                  value={search()}
                  onInput={setSearch}
                />
              }
            />
          }
        >
          <Show
            when={people().length}
            fallback={
              !search().trim() ? (
                <Empty
                  fill
                  illustration={<Illustration name="filter" />}
                  title="No matches"
                  text="You can {action} to see more results."
                  inlineAction={{ label: "clear the filters", onClick: clearFilters }}
                />
              ) : (
                <Empty
                  fill
                  illustration={<Illustration name="search" />}
                  title={`No matches for “${search().trim()}”`}
                  text="You can {action} or enter another term."
                  inlineAction={{ label: "clear the search", onClick: () => setSearch("") }}
                />
              )
            }
          >
            <List label="Colleagues">
              <For each={people()}>
                {(person) => (
                  <Row
                    avatar={{ name: person.name }}
                    strong
                    lines={[person.name, person.team + " · " + person.office]}
                    select={{
                      mode: "row",
                      selected: selection.selected().has(person.id),
                      onChange: (_, how) => selection.select(person.id, { shiftKey: how.range }),
                    }}
                    end={
                      <Button icon="chevron-right" variant="ghost" label={"Details for " + person.name} {...link({ person: person.id })} />
                    }
                  />
                )}
              </For>
            </List>
          </Show>
          <SelectionBar
            count={selection.count()}
            onClear={selection.clear}
            actions={[{ label: "Review", icon: "list-check", primary: true, onClick: () => showReview(true) }]}
          />
          <Dialog title="Selected people" open={review()} onOpenChange={showReview} status={`${selection.count()} selected`} foot={null}>
            <List>
              <For each={people().filter((p) => selection.selected().has(p.id))}>
                {(person) => <Row avatar={{ name: person.name }} lines={[person.name, person.team]} />}
              </For>
            </List>
          </Dialog>
        </Pane>
        <Show when={detail()} keyed>
          {(person) => (
            <Pane
              detail
              label={person.name}
              back={{ label: "Team", ...back() }}
              head={
                <Bar
                  start={<Text type="lead">{person.name}</Text>}
                  end={<Button icon="x" variant="ghost" label="Close" closes {...back()} />}
                />
              }
            >
              <Facts
                items={[
                  { label: "Team", value: person.team },
                  { label: "Office", value: person.office },
                ]}
              />
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

export const states = {
  detail: () => <TeamList address="person=c12" />,
};
