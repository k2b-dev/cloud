// Recipe: a category picker. A `List` the keyboard walks holds the categories in levels: one stop of the Tab key, the
// arrows move the choice, → and ← open and close a level. The chosen category shows beside it, with the picker's one
// deed. The open levels and the choice are the app's: both live in the address, so reload and back show them.
// The column's status row names the keys at its end; a touch screen does not show them.
import {
  Bar,
  Button,
  createCollectionSelection,
  Facts,
  List,
  menuKeys,
  type OnNavigate,
  Pane,
  Row,
  Section,
  StatusRow,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createEffect, For, on, Show } from "solid-js";
import { createAddress } from "./address";

type Category = { value: string; name: string; level: 1 | 2 | 3; parent?: string; articles: number; branch?: boolean };

const categories: readonly Category[] = [
  { value: "wood", name: "Wood", level: 1, articles: 412, branch: true },
  { value: "hardwood", name: "Hardwood", level: 2, parent: "wood", articles: 236, branch: true },
  { value: "oak", name: "Oak", level: 3, parent: "hardwood", articles: 118 },
  { value: "beech", name: "Beech", level: 3, parent: "hardwood", articles: 74 },
  { value: "walnut", name: "Walnut", level: 3, parent: "hardwood", articles: 44 },
  { value: "softwood", name: "Softwood", level: 2, parent: "wood", articles: 176, branch: true },
  { value: "pine", name: "Pine", level: 3, parent: "softwood", articles: 98 },
  { value: "spruce", name: "Spruce", level: 3, parent: "softwood", articles: 78 },
  { value: "boards", name: "Boards", level: 1, articles: 158, branch: true },
  { value: "mdf", name: "MDF", level: 2, parent: "boards", articles: 61 },
  { value: "plywood", name: "Plywood", level: 2, parent: "boards", articles: 97 },
  { value: "fittings", name: "Fittings", level: 1, articles: 287, branch: true },
  { value: "hinges", name: "Hinges", level: 2, parent: "fittings", articles: 112 },
  { value: "handles", name: "Handles", level: 2, parent: "fittings", articles: 175 },
  { value: "finishes", name: "Finishes", level: 1, articles: 93 },
];
const byValue = new Map(categories.map((category) => [category.value, category]));
const count = (value: number) => `${value.toLocaleString("en-GB")} items`;

type Props = { address?: string };

export default function CategoryPicker(props: Props) {
  const { params, link, update } = createAddress(props.address, "category=oak&levels=wood,hardwood");
  const open = () => new Set(params().get("levels")?.split(",") ?? []);
  const back = () => link({ category: undefined });
  // a row shows while every level above it is open
  const shows = (category: Category): boolean => {
    const parent = category.parent === undefined ? undefined : byValue.get(category.parent);
    return parent === undefined || (open().has(parent.value) && shows(parent));
  };
  const shown = () => categories.filter(shows).map((category) => category.value);
  const chosen = createCollectionSelection({
    ids: shown,
    initial: params().getAll("category"),
    multiple: false,
    onChange: ([category]) => {
      if (category !== (params().get("category") ?? undefined)) update({ category });
    },
  });
  createEffect(on(params, (next) => chosen.replace(next.getAll("category"))));
  const current = () => byValue.get([...chosen.selected()][0] ?? "");
  return (
    <Workspace
      // the chosen category opens beside the list; its place shows "Nothing selected" while none is chosen
      detail
    >
      <Pane.Split>
        <Pane
          label="Categories"
          width={{ min: 280, default: 340 }}
          status={
            <StatusRow
              lead={`${categories.length} categories`}
              // only keys the list really has: the arrows choose, → and ← open and close a level
              shortcuts={[
                { keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Move" },
                { keys: [menuKeys("arrowright"), menuKeys("arrowleft")], label: "Expand and collapse" },
              ]}
            />
          }
        >
          <List
            label="Categories"
            selection={chosen}
            onExpandedChange={(value, now) => {
              const next = open();
              if (now) next.add(value);
              else next.delete(value);
              update({ levels: [...next].join(",") });
            }}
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
        <Show when={current()}>{(category) => <CategoryDetail category={category()} back={back()} />}</Show>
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
function CategoryDetail(props: { category: Category; back: { href: string; onNavigate: OnNavigate } }) {
  return (
    <Pane
      detail
      back={{ label: "Categories", ...props.back }}
      label={props.category.name}
      head={
        <Bar
          start={<Text type="lead">{props.category.name}</Text>}
          end={
            <>
              <Button variant="primary" href={`?apply=${props.category.value}`}>
                Apply
              </Button>
              <Button icon="x" label="Close" variant="ghost" closes {...props.back} />
            </>
          }
        />
      }
    >
      <Section title="Details">
        <Facts
          items={[
            { label: "Path", value: path(props.category) },
            { label: "Items", value: count(props.category.articles) },
          ]}
        />
      </Section>
    </Pane>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  none: () => <CategoryPicker address="" />,
  deep: () => <CategoryPicker address="category=spruce&levels=wood,softwood" />,
};
