// Recipe: select people on a touch screen and inspect their details separately.
// Keep the list mounted under the dialog so dismissing it restores focus and the reading position.
import {
  Bar,
  Button,
  createCollectionSelection,
  Dialog,
  Empty,
  Facts,
  HeadSearch,
  Illustration,
  List,
  Pane,
  Row,
  SelectionBar,
  StatusRow,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";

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

export default function TeamList() {
  const [detail, open] = createSignal<(typeof colleagues)[number]>();
  const [review, showReview] = createSignal(false);
  const [search, setSearch] = createSignal("");
  const query = () => search().trim().toLowerCase();
  const people = createMemo(() => colleagues.filter((person) => person.name.toLowerCase().includes(query())));
  const selection = createCollectionSelection({
    checklist: true,
    ids: () => people().map((person) => person.id),
    scope: () => ({ key: query(), total: people().length }),
  });
  const close = () => open(undefined);
  return (
    <Workspace touch>
      <Pane
        label="Team"
        head={
          <Bar start={<Text type="lead">Team</Text>} end={<HeadSearch label="Search by name" value={search()} onInput={setSearch} />} />
        }
        status={<StatusRow lead={people().length === 1 ? "1 person" : people().length + " people"} />}
      >
        <Show
          when={people().length}
          fallback={
            <Empty
              fill
              illustration={<Illustration name="search" />}
              text="No matching names."
              action={{ label: "Clear search", onClick: () => setSearch("") }}
            />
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
                  end={<Button icon="chevron-right" variant="ghost" label={"Details for " + person.name} onClick={() => open(person)} />}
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
        <Dialog title={detail()?.name ?? "Details"} open={!!detail()} onOpenChange={close} foot={<Button onClick={close}>Done</Button>}>
          <Show when={detail()}>
            {(person) => (
              <Facts
                items={[
                  { label: "Team", value: person().team },
                  { label: "Office", value: person().office },
                ]}
              />
            )}
          </Show>
        </Dialog>
        <Dialog
          title="Selected people"
          open={review()}
          onOpenChange={showReview}
          foot={<Button onClick={() => showReview(false)}>Done</Button>}
        >
          <List>
            <For each={people().filter((p) => selection.selected().has(p.id))}>
              {(person) => <Row avatar={{ name: person.name }} lines={[person.name, person.team]} />}
            </For>
          </List>
        </Dialog>
      </Pane>
    </Workspace>
  );
}

export const states = {
  detail: { render: TeamList, press: "Details for Lina Vogt" },
};
