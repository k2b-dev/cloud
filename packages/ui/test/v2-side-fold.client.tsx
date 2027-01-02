import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Input, List, Nav, Pane, Row, Section, Text, Workspace } from "../src/v2";

// A list beside its context column whose `Button opensSide` stands last in a bar with other buttons: the bar moves it
// into its "…" menu where it has no room, also while the column is open (src/v2/side-sheet-menu.browser.test.ts, #7547).

declare global {
  interface Window {
    __bar?: (next: { words?: string; button?: string; shown?: boolean }) => void;
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("side-fold: #root is missing");

const [words, setWords] = createSignal("40 receipts");
const [button, setButton] = createSignal("Details");
const [shown, setShown] = createSignal(true);
window.__bar = (next) => {
  if (next.words !== undefined) setWords(next.words);
  if (next.button !== undefined) setButton(next.button);
  if (next.shown !== undefined) setShown(next.shown);
};

render(
  () => (
    <Workspace
      sidebar={<Nav title="Receipts" icon="file" groups={[{ items: [{ icon: "file", label: "Inbox", href: "#", current: true }] }]} />}
      head={<Bar start={<Text type="lead">Inbox</Text>} />}
    >
      <Show when={shown()}>
        <Pane.Split>
          <Pane
            label="Receipts"
            status={
              <Bar
                start={<Text muted>{words()}</Text>}
                end={
                  <>
                    <Button icon="download">Export</Button>
                    <Button icon="layout-sidebar-right" opensSide>
                      {button()}
                    </Button>
                  </>
                }
              />
            }
          >
            <List label="Receipts">
              <For each={Array.from({ length: 40 }, (_, index) => index + 1)}>{(id) => <Row lines={[`Receipt ${id}`, "Ada Renz"]} />}</For>
            </List>
          </Pane>
          <Pane side={{ from: 1000 }} label="Details" width={{ min: 280, default: 320 }}>
            <Section title="Receipt">
              <Input label="Note" />
            </Section>
          </Pane>
        </Pane.Split>
      </Show>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
