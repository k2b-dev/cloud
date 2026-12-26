import { createMemo, createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Hit, List, Pane, Row, SearchDialog, SearchHead, Text, Workspace } from "../src/v2";

// A search window: its head is one text field (SearchHead), and the marked one of its results (List results) follows
// the arrow keys while the focus stays in the field.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Carets?: number;
  }
}
window.__k2Carets = 0;

const names = Array.from({ length: 30 }, (_, index) => `Order ${index + 1}`);

const Search = () => {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [position, setPosition] = createSignal(0);
  const [narrow, setNarrow] = createSignal(true);
  const found = createMemo(() => names.filter((name) => name.toLowerCase().includes(query().toLowerCase())));
  const value = (name: string) => name.replace(" ", "-");
  const current = () => found()[position()];
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <SearchDialog label="Search orders" open={open()} onOpenChange={setOpen}>
        <Pane
          head={
            <SearchHead
              label="Search orders"
              placeholder="Search for an order"
              value={query()}
              onInput={(next) => {
                setPosition(0);
                setQuery(next);
              }}
              onCaret={() => {
                window.__k2Carets = (window.__k2Carets ?? 0) + 1;
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") setPosition((position() + 1) % found().length);
                if (event.key === "ArrowUp") setPosition((position() - 1 + found().length) % found().length);
              }}
              start={
                <Show when={narrow()}>
                  <Button icon="x" label="Leave the archive" onClick={() => setNarrow(false)} />
                </Show>
              }
              end={<Text>busy</Text>}
              results={{ controls: "orders", expanded: found().length > 0, active: current() && `orders-${value(current()!)}` }}
              onCancel={() => setOpen(false)}
            />
          }
        >
          <List label="Orders" results={{ id: "orders", marked: current() && value(current()!) }}>
            <For each={found()}>
              {(name) => (
                <Row
                  value={value(name)}
                  icon="receipt"
                  lines={[
                    <>
                      <Hit>Order</Hit>
                      {name.slice(5)}
                    </>,
                    "Kitchen",
                  ]}
                  href={`#${value(name)}`}
                />
              )}
            </For>
          </List>
        </Pane>
      </SearchDialog>
    </>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("search head: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Orders">
        <Search />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
