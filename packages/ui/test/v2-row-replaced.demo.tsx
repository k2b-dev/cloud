import { createSignal, For, Index, type JSX, Show } from "solid-js";
import {
  Button,
  Combobox,
  DateInput,
  Dialog,
  List,
  Menu,
  type MenuEntry,
  menuPanel,
  Pane,
  Popover,
  Row,
  Select,
  Table,
  Text,
  VirtualList,
  Workspace,
} from "../src/v2";

// A list as an app often keeps one: a choice in a row makes a new object for that entry, so `For` throws the row away
// with everything that opened from inside it and draws a new one. `window.__when` says when that happens: at once in the
// choice itself, in the next frame, or while the popup is on its way out. `window.__draws` counts what was drawn, so a
// test knows that the row was a new one. `window.__in` puts the entries into another list: a dialog's, one that keeps
// its rows and draws only their end anew, one that draws every row anew and moves the changed one, a windowed list, a
// table, a windowed table. The names are invented.

export type Kind =
  | "menu"
  | "words"
  | "submenu"
  | "panel"
  | "action"
  | "context"
  | "select"
  | "search"
  | "combobox"
  | "date"
  | "popover"
  | "tip"
  | "confirm";
export type When = "now" | "frame" | "closing";
export type Place = "page" | "dialog" | "stays" | "virtual" | "table" | "virtual-table" | "moves";

declare global {
  interface Window {
    __when?: When;
    __in?: Place;
    __draws?: number;
    __below?: number;
    /** Moves the list down the page: the button of a menu that is open moves with it. */
    __lower?: (px: number) => void;
    /** Draws the row of an entry again without a choice, as a refresh does. */
    __again?: (kind: Kind) => void;
  }
}

type Entry = { kind: Kind; level: string; note: string };

const levels = [
  { value: "read", label: "Lesen" },
  { value: "write", label: "Schreiben" },
];
const many = ["Ahorn", "Birke", "Buche", "Eiche", "Esche", "Fichte", "Kiefer", "Linde", "Ulme"];
const kinds: Kind[] = [
  "menu",
  "words",
  "submenu",
  "panel",
  "action",
  "context",
  "select",
  "search",
  "combobox",
  "date",
  "popover",
  "tip",
  "confirm",
];

export function Demo() {
  const [entries, setEntries] = createSignal<Entry[]>(kinds.map((kind) => ({ kind, level: "write", note: "" })));
  const change = (kind: Kind, patch: Partial<Entry> = {}) => {
    if (window.__in === "moves") {
      // every entry comes as a new object, and the changed one goes to the other end
      const others = entries().flatMap((known) => (known.kind === kind ? [] : [{ ...known }]));
      const changed = entries().flatMap((known) => (known.kind === kind ? [{ ...known, ...patch }] : []));
      setEntries(entries()[0]?.kind === kind ? [...others, ...changed] : [...changed, ...others]);
    } else setEntries(entries().map((known) => (known.kind === kind ? { ...known, ...patch } : known)));
  };
  const [down, setDown] = createSignal(0);
  window.__lower = setDown;
  window.__again = change;
  /** The app takes the choice in, when `window.__when` says so. */
  const choose = (kind: Kind, patch: Partial<Entry>) => {
    const take = () => change(kind, patch);
    if (window.__when === "frame") requestAnimationFrame(take);
    else if (window.__when === "closing") setTimeout(take, 60);
    else take();
  };
  /** What a choice without a list of values sets: the other one. */
  const other = (entry: Entry) => ({ level: entry.level === "read" ? "write" : "read" });
  const choice = (entry: Entry): MenuEntry => ({
    title: "Recht",
    choice: entry.level,
    onChoose: (level) => choose(entry.kind, { level }),
    items: levels,
  });
  const items = (entry: Entry): MenuEntry[] => [
    choice(entry),
    { label: "Entfernen", icon: "x", danger: true, onClick: () => setEntries(entries().filter((known) => known !== entry)) },
  ];
  const end = (entry: Entry): JSX.Element => {
    const label = `Recht: ${entry.kind}`;
    const word = levels.find((each) => each.value === entry.level)?.label ?? "";
    if (entry.kind === "menu") return <Menu label={label} items={items(entry)} />;
    if (entry.kind === "words") return <Menu items={items(entry)}>{word}</Menu>;
    if (entry.kind === "submenu") return <Menu label={label} items={[{ label: "Ändern", items: [choice(entry)] }]} />;
    if (entry.kind === "panel")
      return (
        <Menu
          label={label}
          items={[
            {
              label: "Notiz",
              panel: menuPanel((close) => (
                <Button
                  onClick={() => {
                    choose("panel", other(entry));
                    close();
                  }}
                >
                  Übernehmen
                </Button>
              )),
            },
          ]}
        />
      );
    if (entry.kind === "select")
      return <Select label={label} options={levels} value={entry.level} onChange={(level) => choose("select", { level })} />;
    if (entry.kind === "search")
      return <Select label={label} placeholder="Baum" options={many} value={entry.note} onChange={(note) => choose("search", { note })} />;
    if (entry.kind === "combobox")
      return (
        <Combobox
          label={label}
          value={entry.note}
          load={async (text) => ({ items: many.filter((tree) => tree.includes(text)).map((tree) => ({ value: tree, label: tree })) })}
          onChange={(note, item) => item && choose("combobox", { note })}
        />
      );
    if (entry.kind === "date")
      return <DateInput label={label} value={entry.note || "2026-12-10"} onInput={(note) => note && choose("date", { note })} />;
    if (entry.kind === "popover") {
      const [open, setOpen] = createSignal(false);
      return (
        <Popover
          label={label}
          open={open()}
          onOpenChange={setOpen}
          content={
            <Button
              onClick={() => {
                choose("popover", other(entry));
                setOpen(false);
              }}
            >
              Übernehmen
            </Button>
          }
        />
      );
    }
    if (entry.kind === "tip") return <Button icon="refresh" label={label} onClick={() => choose("tip", other(entry))} />;
    if (entry.kind === "confirm")
      return (
        <Button
          icon="trash"
          label={label}
          onClick={async () => {
            if (await Dialog.confirm({ title: "Recht ändern?", confirm: "Ändern" })) choose("confirm", other(entry));
          }}
        />
      );
    return undefined;
  };
  const drawn = () => {
    window.__draws = (window.__draws ?? 0) + 1;
  };
  const draw = (entry: Entry) => {
    drawn();
    const row = () => (
      <Row
        icon="users-group"
        lines={[`Werkstatt ${entry.kind}`, `${entry.level} ${entry.note}`]}
        end={end(entry)}
        action={entry.kind === "action" ? { label: `Recht: ${entry.kind}`, items: items(entry) } : undefined}
        onOpen={entry.kind === "context" ? () => undefined : undefined}
      />
    );
    return entry.kind === "context" ? <Menu.Context items={items(entry)}>{row()}</Menu.Context> : row();
  };
  const cell = (entry: Entry) => {
    drawn();
    return end(entry);
  };
  const table = (virtual: boolean) => (
    <Table
      label="Wer lesen darf"
      rows={entries()}
      rowKey={(entry) => entry.kind}
      virtual={virtual ? { restoreKey: "row-replaced" } : undefined}
      columns={[
        { title: "Name", cell: (entry) => `Werkstatt ${entry.kind}` },
        { title: "Recht", cell },
      ]}
    />
  );
  const lists: Record<Place, () => JSX.Element> = {
    page: () => (
      <List label="Wer lesen darf">
        <For each={entries()}>{draw}</For>
      </List>
    ),
    dialog: () => lists.page(),
    moves: () => lists.page(),
    stays: () => (
      <List label="Wer lesen darf">
        <Index each={entries()}>
          {(entry) => (
            <Row
              lines={[`Werkstatt ${entry().kind}`, entry().level]}
              end={
                <Show when={entry()} keyed>
                  {cell}
                </Show>
              }
            />
          )}
        </Index>
      </List>
    ),
    virtual: () => (
      <VirtualList label="Wer lesen darf" items={entries()} rowKey={(entry) => entry.kind} restoreKey="row-replaced">
        {draw}
      </VirtualList>
    ),
    table: () => table(false),
    // a windowed table fills its pane, so it needs one with a height
    "virtual-table": () => (
      <div style={{ height: "640px", display: "flex" }}>
        <Workspace>
          <Pane label="Zeilen">{table(true)}</Pane>
        </Workspace>
      </div>
    ),
  };
  const place = () => window.__in ?? "page";
  const list = () => (
    <>
      {lists[place()]()}
      <Text type="meta">Ende der Liste</Text>
    </>
  );
  const below = () => (
    <Button
      variant="primary"
      onClick={() => {
        window.__below = (window.__below ?? 0) + 1;
      }}
    >
      Weiter
    </Button>
  );
  // the styles of v2 hold inside this class
  return (
    <div class="k2-ui">
      <Show
        when={place() === "dialog"}
        fallback={
          <div style={{ width: "100%", padding: "16px", "padding-top": `${16 + down()}px` }}>
            {list()}
            {below()}
          </div>
        }
      >
        <Dialog title="Neuer Kanal" open onOpenChange={() => undefined} foot={below()}>
          {list()}
        </Dialog>
      </Show>
    </div>
  );
}
