import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Input, List, Menu, Pane, RecordHead, Row, Text, VirtualList, Workspace } from "../src/v2";

// A list with the open record beside it (RecordHead pager with `beside`): ↑ and ↓ page, also with the focus in the list.
// A press on a link is taken in place here (no page loads): `__k2Pages` holds the addresses pressed. With `__k2ListKeys`
// set before mounting, the list is a `List keys`, whose rows take the focus and walk with the same arrows. Otherwise it is a
// `VirtualList` with a field above it and a menu in each row. `__k2Second` shows a second list with its record.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ListKeys?: boolean;
    __k2Pages?: string[];
    __k2Second?: () => void;
  }
}

const numbers = Array.from({ length: 40 }, (_, index) => index + 1);
const [open, setOpen] = createSignal(3);
const [second, setSecond] = createSignal(false);
const [asks, setAsks] = createSignal(false);
window.__k2Pages = [];
window.__k2Second = () => setSecond(true);
document.addEventListener(
  "click",
  (event) => {
    const link = (event.target as Element).closest("a[href]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href")!;
    window.__k2Pages!.push(href);
    const to = /^#r-(\d+)$/.exec(href);
    if (to) setOpen(Number(to[1]));
  },
  true,
);

const pager = (beside: string) => ({
  beside,
  prev: open() > 1 ? { href: `#r-${open() - 1}` } : undefined,
  next: open() < numbers.length ? { href: `#r-${open() + 1}` } : undefined,
});

const root = document.getElementById("root");
if (!root) throw new Error("record-pager-beside: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einlieferungen">
        <div id="records">
          <Show
            when={window.__k2ListKeys}
            fallback={
              <>
                <Input label="Suchen" value="Kante" />
                <div style={{ display: "flex", "flex-direction": "column", height: "320px" }}>
                  <VirtualList
                    label="Einlieferungen"
                    items={numbers}
                    rowKey={(number) => String(number)}
                    row={(number) => (
                      <Row
                        lines={[`Einlieferung ${number}`]}
                        href={`#r-${number}`}
                        current={open() === number}
                        action={<Menu label={`Mehr zu ${number}`} items={[{ label: "Umbenennen" }, { label: "Drucken" }]} />}
                      />
                    )}
                  />
                </div>
              </>
            }
          >
            <List label="Einlieferungen" keys={{}}>
              <For each={numbers.slice(0, 8)}>
                {(number) => (
                  <Row value={String(number)} lines={[`Einlieferung ${number}`]} href={`#r-${number}`} current={open() === number} />
                )}
              </For>
            </List>
          </Show>
        </div>
      </Pane>
      <Pane
        detail
        label={`Einlieferung ${open()}`}
        head={
          <RecordHead
            name={`Einlieferung ${open()}`}
            pager={pager("records")}
            actions={<Button onClick={() => setAsks(true)}>Stornieren</Button>}
          />
        }
      >
        <Input label="Notiz" value="Kante prüfen" />
        <For each={numbers}>{(line) => <Text>Artikel {line} ist aufgenommen.</Text>}</For>
      </Pane>
      <Show when={second()}>
        <Pane label="Zweite Einlieferung" head={<RecordHead name="Zweite Einlieferung" pager={pager("elsewhere")} />}>
          <Text>Eine zweite Liste hat ihren eigenen Datensatz.</Text>
        </Pane>
      </Show>
      <Dialog title="Einlieferung stornieren" open={asks()} onOpenChange={setAsks}>
        <Text>Die Einlieferung bleibt in der Liste.</Text>
      </Dialog>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
