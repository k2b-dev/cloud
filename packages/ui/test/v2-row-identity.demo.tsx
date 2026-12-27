import { createSignal, For, type JSX, Show } from "solid-js";
import { Button, List, Menu, type MenuEntry, Row, Table, VirtualList } from "../src/v2";

// Lists whose entries change while a person uses one of them: the entry is drawn again, goes, makes room for another
// one, moves, or a refresh comes later. Three entries have the same name, and the one that arrives has it too, so only
// the key or the place can tell them apart (`data-entry` says which one it is). `window.__list` says which list draws
// them: with `fresh`, every change brings all entries as new objects, as a list loaded again does.

export type ListKind = "list" | "list fresh" | "table" | "table fresh" | "table keyed" | "virtual list" | "area";
export type Change = "redrawn" | "gone" | "swapped" | "moved" | "none";

declare global {
  interface Window {
    __list?: ListKind;
    /** What the next press or choice does to its entry. */
    __change?: Change;
    /** Changes the second entry without a person, as a refresh does. */
    __later?: (change: Change) => void;
    __used?: string[];
  }
}

type Entry = { id: string; name: string; level: string };
const start: Entry[] = [
  { id: "a", name: "Anna", level: "write" },
  { id: "b", name: "Kim", level: "write" },
  { id: "c", name: "Kim", level: "write" },
  { id: "d", name: "Carla", level: "write" },
  { id: "e", name: "Kim", level: "write" },
  { id: "f", name: "Dora", level: "write" },
];

export function Demo() {
  const [entries, setEntries] = createSignal(start);
  const list = () => window.__list ?? "list";
  const change = (id: string, what: Change) => {
    if (what === "none") return;
    const known = entries();
    const changed = known.filter((each) => each.id === id).map((each) => ({ ...each, level: each.level === "read" ? "write" : "read" }));
    const others = known.filter((each) => each.id !== id);
    const next = {
      redrawn: () => known.map((each) => (each.id === id ? changed[0]! : each)),
      gone: () => others,
      swapped: () => [...others, { id: "new", name: "Kim", level: "write" }],
      moved: () => [...others, ...changed],
    }[what]();
    setEntries(list() === "list" || list() === "table" ? next : next.map((each) => ({ ...each })));
  };
  window.__later = (what) => change("b", what);
  const use = (entry: Entry) => {
    window.__used = [...(window.__used ?? []), entry.id];
    change(entry.id, window.__change ?? "none");
  };
  const items = (entry: Entry): MenuEntry[] => [{ label: "Ändern", onClick: () => use(entry) }, { label: "Kopieren" }];
  const end = (entry: Entry): JSX.Element => (
    <span data-entry={entry.id}>
      <Button icon="refresh" label="Drücken" onClick={() => use(entry)} />
      <Menu label="Mehr" items={items(entry)} />
    </span>
  );
  const draw = (entry: Entry) => (
    <Menu.Context items={items(entry)}>
      <Row lines={[entry.name, entry.level]} end={end(entry)} onOpen={() => undefined} />
    </Menu.Context>
  );
  const table = (keyed: boolean) => (
    <Table
      label="Wer lesen darf"
      rows={entries()}
      rowKey={keyed ? (entry) => entry.id : undefined}
      open={() => ({ onOpen: () => undefined })}
      menu={items}
      columns={[
        { title: "Name", cell: (entry) => entry.name },
        { title: "Recht", cell: (entry) => entry.level },
        { title: "Mehr", cell: end },
      ]}
    />
  );
  const drawn = (): JSX.Element => {
    if (list() === "virtual list")
      return (
        <VirtualList label="Wer lesen darf" items={entries()} rowKey={(entry) => entry.id} restoreKey="row-identity" lines={2}>
          {draw}
        </VirtualList>
      );
    if (list().startsWith("table")) return table(list() === "table keyed");
    if (list() === "area")
      return (
        <Menu.Context items={[...items(start[0]!), { label: "Weitere", items: [{ label: "Drucken" }] }]}>
          <div style={{ height: "895px" }} tabindex={0} role="group" aria-label="Fläche" />
        </Menu.Context>
      );
    return (
      <List label="Wer lesen darf">
        <For each={entries()}>{draw}</For>
      </List>
    );
  };
  return (
    <div class="k2-ui">
      <Show when={list() !== "area"} fallback={drawn()}>
        <div style={{ width: "100%", padding: "16px" }}>{drawn()}</div>
      </Show>
    </div>
  );
}
