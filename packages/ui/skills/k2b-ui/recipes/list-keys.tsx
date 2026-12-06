// Recipe: a category picker. A `List` the keyboard walks holds the categories in levels: one stop of the Tab key, the
// arrows move the choice, → and ← open and close a level. The chosen category shows beside it, with the picker's one
// deed. The open levels and the choice are the app's: here signals, in an app the address, so reload and back show them.
// The column's status row names the keys at its end; a touch screen does not show them.
import { Bar, Button, createCollectionSelection, Facts, List, menuKeys, Pane, Row, Section, StatusRow, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";

type Category = { value: string; name: string; level: 1 | 2 | 3; parent?: string; articles: number; branch?: boolean };

const categories: readonly Category[] = [
  { value: "holz", name: "Holz", level: 1, articles: 412, branch: true },
  { value: "laubholz", name: "Laubholz", level: 2, parent: "holz", articles: 236, branch: true },
  { value: "eiche", name: "Eiche", level: 3, parent: "laubholz", articles: 118 },
  { value: "buche", name: "Buche", level: 3, parent: "laubholz", articles: 74 },
  { value: "nussbaum", name: "Nussbaum", level: 3, parent: "laubholz", articles: 44 },
  { value: "nadelholz", name: "Nadelholz", level: 2, parent: "holz", articles: 176, branch: true },
  { value: "kiefer", name: "Kiefer", level: 3, parent: "nadelholz", articles: 98 },
  { value: "fichte", name: "Fichte", level: 3, parent: "nadelholz", articles: 78 },
  { value: "plattenwerkstoffe", name: "Plattenwerkstoffe", level: 1, articles: 158, branch: true },
  { value: "mdf", name: "MDF", level: 2, parent: "plattenwerkstoffe", articles: 61 },
  { value: "multiplex", name: "Multiplex", level: 2, parent: "plattenwerkstoffe", articles: 97 },
  { value: "beschlaege", name: "Beschläge", level: 1, articles: 287, branch: true },
  { value: "scharniere", name: "Scharniere", level: 2, parent: "beschlaege", articles: 112 },
  { value: "griffe", name: "Griffe", level: 2, parent: "beschlaege", articles: 175 },
  { value: "oberflaechen", name: "Oberflächen", level: 1, articles: 93 },
];
const byValue = new Map(categories.map((category) => [category.value, category]));
const count = (value: number) => `${value.toLocaleString("de-DE")} Artikel`;

type Props = { chosen?: string; open?: readonly string[] };

export default function CategoryPicker(props: Props) {
  // the open levels and the chosen category; an app keeps both in the address (`?kategorie=eiche`)
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set(props.open ?? ["holz", "laubholz"]));
  // a row shows while every level above it is open
  const shows = (category: Category): boolean => {
    const parent = category.parent === undefined ? undefined : byValue.get(category.parent);
    return parent === undefined || (open().has(parent.value) && shows(parent));
  };
  const shown = () => categories.filter(shows).map((category) => category.value);
  const chosen = createCollectionSelection({
    ids: shown,
    initial: props.chosen === undefined ? ["eiche"] : props.chosen ? [props.chosen] : [],
    multiple: false,
  });
  const current = () => byValue.get([...chosen.selected()][0] ?? "");
  return (
    <Workspace
      // the chosen category opens beside the list; its place says so while none is chosen
      detail
      detailEmpty={{ icon: "package", text: "Keine Kategorie gewählt" }}
      head={<Bar start={<Text type="body">Kategorie wählen</Text>} />}
    >
      <Pane.Split>
        <Pane
          label="Kategorien"
          width={{ min: 280, default: 340 }}
          status={
            <StatusRow
              lead={`${categories.length} Kategorien`}
              // only keys the list really has: the arrows choose, → and ← open and close a level
              shortcuts={[
                { keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Wählen" },
                { keys: [menuKeys("arrowright"), menuKeys("arrowleft")], label: "Auf- und zuklappen" },
              ]}
            />
          }
        >
          <List
            label="Kategorien"
            selection={chosen}
            onExpandedChange={(value, now) =>
              setOpen((all) => {
                const next = new Set(all);
                if (now) next.add(value);
                else next.delete(value);
                return next;
              })
            }
          >
            <For each={categories}>
              {(category) => (
                <Show when={shows(category)}>
                  <Row
                    value={category.value}
                    level={category.level}
                    expanded={category.branch ? open().has(category.value) : undefined}
                    lines={[category.name]}
                    meta={count(category.articles)}
                  />
                </Show>
              )}
            </For>
          </List>
        </Pane>
        <Show when={current()}>{(category) => <CategoryDetail category={category()} />}</Show>
      </Pane.Split>
    </Workspace>
  );
}

// the way to a category, from the top level
const path = (category: Category): string => {
  const parent = category.parent === undefined ? undefined : byValue.get(category.parent);
  return parent ? `${path(parent)} › ${category.name}` : category.name;
};

/** The chosen category beside the list, with the one deed of the picker. */
function CategoryDetail(props: { category: Category }) {
  return (
    <Pane
      detail
      label={props.category.name}
      head={<Bar start={<Text type="lead">{props.category.name}</Text>} end={<Button variant="primary">Übernehmen</Button>} />}
    >
      <Section icon="package" title="Angaben">
        <Facts
          items={[
            { label: "Pfad", value: path(props.category) },
            { label: "Artikel", value: count(props.category.articles) },
          ]}
        />
      </Section>
    </Pane>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  none: () => <CategoryPicker chosen="" open={[]} />,
  deep: () => <CategoryPicker chosen="fichte" open={["holz", "nadelholz"]} />,
};
