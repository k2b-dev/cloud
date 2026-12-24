import {
  Button,
  Check,
  Chip,
  createCollectionSelection,
  Dialog,
  Empty,
  Facts,
  HeadSearch,
  Illustration,
  List,
  RecordHead,
  Row,
  Section,
  SelectionBar,
  StatusRow,
  Tools,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { back, catalog, matchText, navigate, returnPoint, Screen, scene } from "./screen";

const teams = ["Design", "Development", "Editorial", "Operations", "Consulting"];
const people = [
  "Lina Vogt",
  "Tom Brandt",
  "Lea Jordan",
  "Emil Lorenz",
  "Marla Klein",
  "Theo Keller",
  "Ari Kim",
  "Leonie Arendt",
  "Jona May",
  "Tara Richter",
  "Felix Stein",
  "Farah Amiri",
  "Mara Berg",
  "Nora Pfeil",
  "Karl Bauer",
  "Ada Kern",
  "Toni Gruen",
  "Paul Weber",
  "Anton Ritter",
  "Juri Bach",
  "Iris Walter",
  "Lou Weiss",
  "Hedi Lang",
  "Sam Gruber",
].map((name, i) => ({
  name,
  id: String(i),
  team: teams[i % 5],
  place: ["Berlin", "Munich", "Vienna", "Basel", "Hamburg", "Cologne", "Leipzig"][i % 7],
  last: ["Today", "Yesterday", "17 Dec", "15 Dec", "12 Dec", "9 Dec", "4 Dec", "1 Dec"][Math.floor(i / 3)],
}));

export default function People() {
  const slug = scene().startsWith("detail-person-") ? history.state?.from : scene();
  const entry = catalog.find((item) => item.slug === slug && item.source === "people") ?? catalog[0];
  const [query, search] = createSignal("");
  const [filter, setFilter] = createSignal<string[]>([]);
  const [draft, setDraft] = createSignal<string[]>();
  const [review, setReview] = createSignal(false);
  const matches = createMemo(() =>
    people.filter(
      (p) =>
        (!filter().length || filter().includes(p.team)) && matchText(p.name + " " + p.team + " " + p.place).includes(matchText(query())),
    ),
  );
  const selection = createCollectionSelection({
    checklist: true,
    ids: () => matches().map((p) => p.id),
    scope: () => ({ key: JSON.stringify([query(), filter()]), total: matches().length }),
  });
  if (entry.slug === "selectionbar") selection.replace(["0", "2"]);
  const detail = createMemo(() => people.find((p) => scene() === "detail-person-" + p.id));
  const place = returnPoint();
  const list = () => {
    onMount(place.restore);
    return (
      <Screen
        title={entry.title}
        icon={entry.icon}
        tools={<HeadSearch label="Search the list" value={query()} onInput={search} />}
        status={
          <StatusRow
            filters={
              <Button icon="filter" pressed={filter().length > 0} onClick={() => setDraft(filter())}>
                Filter
              </Button>
            }
            lead={
              matches().length + " " + (matches().length === 1 ? "person" : "people") + (filter().length ? " · " + filter().join(", ") : "")
            }
          />
        }
      >
        <Show
          when={matches().length}
          fallback={
            <Empty
              fill
              illustration={<Illustration name="search" />}
              text="No results. Try a different name or team."
              action={{
                label: "Reset",
                onClick: () => {
                  search("");
                  setFilter([]);
                },
              }}
            />
          }
        >
          <List label="People">
            <For each={matches()}>
              {(person) => {
                const label = "Details for " + person.name;
                return (
                  <Row
                    lines={[person.name, person.team + " · " + person.place]}
                    avatar={{ name: person.name }}
                    strong
                    select={{
                      mode: "row",
                      selected: selection.selected().has(person.id),
                      onChange: (_, how) => selection.select(person.id, { shiftKey: how.range }),
                    }}
                    end={
                      <Button
                        icon="chevron-right"
                        variant="ghost"
                        label={label}
                        onClick={() => {
                          place.remember(label);
                          navigate("detail-person-" + person.id);
                        }}
                      />
                    }
                  />
                );
              }}
            </For>
          </List>
        </Show>
        <SelectionBar
          count={selection.count()}
          actions={[{ label: "Review", icon: "list-check", primary: true, onClick: () => setReview(true) }]}
          onClear={selection.clear}
        />
        <Dialog
          title="Filter by team"
          open={!!draft()}
          onOpenChange={() => setDraft(undefined)}
          foot={
            <Tools>
              <Button onClick={() => setDraft([])}>Clear</Button>
              <Button
                variant="primary"
                onClick={() => {
                  setFilter(draft() ?? []);
                  setDraft(undefined);
                }}
              >
                Apply
              </Button>
            </Tools>
          }
        >
          <For each={teams}>
            {(team) => (
              <Check
                label={team}
                checked={draft()?.includes(team) ?? false}
                onChange={(on) => setDraft((values = []) => (on ? [...values, team] : values.filter((v) => v !== team)))}
              />
            )}
          </For>
        </Dialog>
        <Dialog
          title="Selected people"
          open={review()}
          onOpenChange={setReview}
          foot={<Button onClick={() => setReview(false)}>Done</Button>}
        >
          <List>
            <For each={matches().filter((p) => selection.selected().has(p.id))}>
              {(p) => <Row lines={[p.name, p.team]} avatar={{ name: p.name }} />}
            </For>
          </List>
        </Dialog>
      </Screen>
    );
  };
  return (
    <Show when={detail()} keyed fallback={list()}>
      {(person) => (
        <Screen
          title="Detail"
          icon="user"
          back={() => back(entry.slug)}
          primary={{
            label: selection.selected().has(person.id) ? "Deselect" : "Select",
            icon: "square-check",
            onClick: () => selection.toggle(person.id),
          }}
        >
          <RecordHead name={person.name} actions={<Chip status="ok">Active</Chip>} />
          <Section title="Team member">
            <Facts
              items={[
                { label: "Team", value: person.team },
                { label: "Location", value: person.place },
                { label: "Last change", value: person.last },
              ]}
            />
          </Section>
        </Screen>
      )}
    </Show>
  );
}
