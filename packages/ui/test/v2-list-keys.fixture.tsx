import { createSignal, For, Show } from "solid-js";
import { createCollectionSelection, List, ListGroup, Pane, Row, Workspace } from "../src/v2";

// Lists the keyboard walks (`List keys`, `onExpandedChange`, `selection`): a tree of categories of three levels, a
// list of colours to choose several of, a checklist, a list of places whose rows open links, a plain list beside
// them that stays a list, and a long list of shelves with a group's head in it. The server renders it, the browser
// hydrates it.

declare global {
  interface Window {
    __listKeys: {
      /** `keys.onAction` calls, by value. */
      actions: string[];
      /** `onExpandedChange` calls. */
      expanded: [string, boolean][];
      /** The chosen colours and ticks, as the selections report them. */
      colours: () => readonly string[];
      ticks: () => readonly string[];
      /** The chosen shelf; shelf b cannot be chosen. */
      shelves: () => readonly string[];
      /** A colour leaves the list. */
      removeColour: (value: string) => void;
    };
  }
}

type Category = { value: string; name: string; level: 1 | 2 | 3; parent?: string; branch?: boolean };
const categories: readonly Category[] = [
  { value: "holz", name: "Holz", level: 1, branch: true },
  { value: "laubholz", name: "Laubholz", level: 2, parent: "holz", branch: true },
  { value: "eiche", name: "Eiche", level: 3, parent: "laubholz" },
  { value: "buche", name: "Buche", level: 3, parent: "laubholz" },
  { value: "nadelholz", name: "Nadelholz", level: 2, parent: "holz" },
  { value: "metall", name: "Metall", level: 1, branch: true },
  { value: "stahl", name: "Stahl", level: 2, parent: "metall" },
  { value: "stein", name: "Stein", level: 1 },
];

export function Fixture() {
  const actions: string[] = [];
  const expanded: [string, boolean][] = [];
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set(["holz"]));
  // a row shows while every row above it on its path is open
  const shows = (category: Category): boolean => {
    const parent = categories.find((each) => each.value === category.parent);
    return !parent || (open().has(parent.value) && shows(parent));
  };
  const [colours, setColours] = createSignal(["rot", "gruen", "blau", "gelb", "schwarz"]);
  const colourSelection = createCollectionSelection({ ids: colours, initial: ["blau"], multiple: true });
  const ticks = ["brett", "leim", "schrauben"] as const;
  const tickSelection = createCollectionSelection({ ids: () => ticks, checklist: true });
  const shelves = ["a", "b", "c"] as const;
  const shelfSelection = createCollectionSelection({ ids: () => shelves, multiple: false, isDisabled: (id) => id === "b" });
  if (typeof window !== "undefined")
    window.__listKeys = {
      actions,
      expanded,
      colours: () => [...colourSelection.selected()],
      ticks: () => [...tickSelection.selected()],
      shelves: () => [...shelfSelection.selected()],
      removeColour: (value) => setColours((all) => all.filter((each) => each !== value)),
    };
  return (
    <Workspace>
      <Pane label="Listen">
        <List
          label="Kategorien"
          keys={{ onAction: (value) => actions.push(value) }}
          onExpandedChange={(value, now) => {
            expanded.push([value, now]);
            setOpen((all) => {
              const next = new Set(all);
              if (now) next.add(value);
              else next.delete(value);
              return next;
            });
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
                />
              </Show>
            )}
          </For>
        </List>
        <List label="Farben" selection={colourSelection}>
          <For each={colours()}>{(colour) => <Row value={colour} lines={[colour]} />}</For>
        </List>
        <List label="Material" selection={tickSelection}>
          <For each={ticks}>{(tick) => <Row value={tick} lines={[tick]} />}</For>
        </List>
        <List label="Orte" keys={{}}>
          <Row value="lager" href="#lager" lines={["Lager"]} />
          <Row value="werkstatt" href="#werkstatt" lines={["Werkstatt"]} />
        </List>
        <List label="Fächer" selection={shelfSelection}>
          <For each={shelves}>{(shelf) => <Row value={shelf} lines={[`Fach ${shelf.toUpperCase()}`]} />}</For>
        </List>
        <List label="Seiten">
          <Row href="#start" lines={["Start"]} />
          <Row href="#hilfe" lines={["Hilfe"]} />
        </List>
        <List label="Regale" keys={{}}>
          <For each={["r1", "r2", "r3", "r4", "r5", "r6"]}>{(shelf) => <Row value={shelf} lines={[`Regal ${shelf}`]} />}</For>
          <ListGroup label="Hinten" />
          <For each={["r7", "r8", "r9", "r10", "r11", "r12"]}>{(shelf) => <Row value={shelf} lines={[`Regal ${shelf}`]} />}</For>
        </List>
      </Pane>
    </Workspace>
  );
}
