import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { Dropdown } from "../src/actions";
import { AnchoredPopover } from "../src/layout";
import FloatingWindow, { openFloatingWindow } from "../src/layout/FloatingWindow";
import { Combobox, Dialog, Digest, type LookupLoad, Menu, Pane, Select, Table, Workspace } from "../src/v2";

// A chain of things that open, each from inside the one before, for escape-order.browser.test.ts. Level 0 is the page.
// Every level has a field for a text that has to stay, and one control that opens the next thing.

export type Around = "window" | "own window" | "dialog" | "popover" | "row" | "entry";
export type Inside = "combobox" | "select" | "menu" | "v2 menu";
export type Kind = Around | Inside;

const trees = ["Alder", "Birch"].map((label) => ({ value: label.toLowerCase(), label }));
const load: LookupLoad = async (query) => ({ items: trees.filter((tree) => tree.label.toLowerCase().includes(query.toLowerCase())) });

type Opening = { level: number; next: () => JSX.Element };

/** A button that opens something, which stands beside it. */
const Button = (props: { level: number; children: (button: () => HTMLElement | undefined, close: () => void) => JSX.Element }) => {
  const [button, setButton] = createSignal<HTMLElement>();
  return (
    <>
      <button type="button" onClick={(event) => setButton(event.currentTarget)}>
        Open {props.level}
      </button>
      {props.children(button, () => setButton())}
    </>
  );
};

const kinds: Record<Kind, (opening: Opening) => JSX.Element> = {
  window: ({ level, next }) => (
    <button
      type="button"
      onClick={() => openFloatingWindow(next, { title: `Window ${level}`, rect: { x: 80 * level, y: 40, width: 640, height: 640 } })}
    >
      Open {level}
    </button>
  ),
  // The application renders the window itself, so it stands in the tree of what opened it, and gives the focus back.
  "own window": ({ level, next }) => (
    <Button level={level}>
      {(button, close) => (
        <Show when={button()}>
          <FloatingWindow
            title={`Window ${level}`}
            rect={{ x: 80 * level, y: 40, width: 640, height: 640 }}
            onClose={() => {
              const opener = button();
              close();
              opener?.focus();
            }}
          >
            {next()}
          </FloatingWindow>
        </Show>
      )}
    </Button>
  ),
  dialog: ({ level, next }) => (
    <Button level={level}>
      {(button, close) => (
        <Dialog title={`Dialog ${level}`} open={button() !== undefined} onOpenChange={(open) => !open && close()} foot={<span />}>
          {next()}
        </Dialog>
      )}
    </Button>
  ),
  popover: ({ level, next }) => (
    <Button level={level}>
      {(button, close) => (
        <AnchoredPopover anchor={button()} onClose={close} label={`Popover ${level}`}>
          {next()}
        </AnchoredPopover>
      )}
    </Button>
  ),
  row: ({ next }) => (
    <Table
      label="Receipts"
      rows={[{ id: "1", name: "Pallets" }]}
      rowKey={(row) => row.id}
      columns={[{ title: "Name", cell: (row) => row.name }]}
      expand={{ content: next }}
    />
  ),
  entry: ({ next }) => <Digest timeline activity={[{ id: "1", text: "Changed", at: "2026-01-05", time: "10:00", detail: next }]} />,
  combobox: () => {
    const [value, setValue] = createSignal("");
    return <Combobox label="Tree" value={value()} onChange={setValue} load={load} />;
  },
  select: () => <Select label="Tree" placeholder="Any tree" load={load} openOnFocus />,
  menu: () => (
    <Dropdown.Root items={[{ label: "Newest first", action: () => {} }]}>
      <Dropdown.Trigger>Order</Dropdown.Trigger>
    </Dropdown.Root>
  ),
  "v2 menu": () => <Menu label="Order" items={[{ label: "Newest first", onClick: () => {} }]} />,
};

const Level = (props: { chain: Kind[]; level: number }) => {
  const kind = () => props.chain[props.level];
  return (
    <div class="level" data-level={props.level} style={{ display: "grid", gap: "8px", padding: "8px" }}>
      <input aria-label={`Text ${props.level}`} />
      <Show when={kind()} keyed>
        {(next) => (
          <div class="opener" data-opener={props.level}>
            {kinds[next]({ level: props.level + 1, next: () => <Level chain={props.chain} level={props.level + 1} /> })}
          </div>
        )}
      </Show>
    </div>
  );
};

const [chains, setChains] = createSignal<Kind[][]>([]);
declare global {
  interface Window {
    chain: (chain?: Kind[]) => void;
  }
}
window.chain = (chain) => setChains(chain ? [chain] : []);

render(
  () => (
    <Workspace>
      <Pane label="Page">
        <For each={chains()}>{(chain) => <Level chain={chain} level={0} />}</For>
      </Pane>
    </Workspace>
  ),
  document.getElementById("root")!,
);
