import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { AnchoredPopover } from "../src/layout";
import { Bar, Button, Combobox, Dialog, List, Pane, Row, Section, Text, Workspace } from "../src/v2";

// A note's details as Notebooks shows them (cloud-dev/notebooks-details-v2, direction B): beside the note on a wide
// screen, over it as a sheet on the phone (`Pane detail phone="sheet"`). The details are open from the start, as after
// a reload with them in the address; their way back closes them, as a soft navigation would. `window.__k2Sheet` set
// before it holds the variant: "bare" gives the details no head, so the way back names them; "field" gives them a field
// that empties itself on Escape, one with a list of suggestions, and a
// dialog with a popover in it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Sheet?: string;
    __k2Closed?: number;
    __k2Open?: () => void;
  }
}

const bare = (window.__k2Sheet ?? "").includes("bare");
const [place, setPlace] = createSignal("");
const [asking, setAsking] = createSignal(false);
const [anchor, setAnchor] = createSignal<HTMLElement>();
const field = (window.__k2Sheet ?? "").includes("field");
const headings = Array.from({ length: 24 }, (_, index) => `Abschnitt ${index + 1}`);
const root = document.getElementById("root");
if (!root) throw new Error("detail-sheet: #root is missing");
window.__k2Closed = 0;
render(() => {
  const [open, setOpen] = createSignal(true);
  window.__k2Open = () => setOpen(true);
  const close = () => {
    window.__k2Closed = (window.__k2Closed ?? 0) + 1;
    setOpen(false);
  };
  return (
    <Workspace
      head={
        <Bar
          start={
            <Text type="row" weight="strong">
              Lager & Logistik
            </Text>
          }
        />
      }
    >
      <Pane.Split>
        <Pane label="Wareneingang">
          <Section title="Wareneingang">
            <Text>Der Wareneingang ist die erste Station im Lager.</Text>
            <Button onClick={() => setOpen(true)}>Details</Button>
          </Section>
        </Pane>
        <Show when={open()}>
          <Pane
            detail
            phone="sheet"
            label="Details zur Notiz"
            back={{ label: "Notiz", onClick: close }}
            head={
              bare ? undefined : (
                <Bar
                  start={
                    <Text type="row" weight="strong">
                      Wareneingang
                    </Text>
                  }
                  end={<Button icon="x" label="Details schließen" closes onClick={close} />}
                />
              )
            }
          >
            <Section title="Inhalt">
              <Show when={field}>
                <input
                  aria-label="Filter"
                  onKeyDown={(event) => {
                    if (event.key !== "Escape" || !event.currentTarget.value) return;
                    event.preventDefault();
                    event.currentTarget.value = "";
                  }}
                />
                <Combobox
                  label="Ort"
                  value={place()}
                  onChange={setPlace}
                  load={async () => ({ items: [{ value: "rampe", label: "Rampe" }] })}
                />
                <Button onClick={() => setAsking(true)}>Umbenennen</Button>
                <Dialog title="Umbenennen" open={asking()} onOpenChange={setAsking} foot={<span />}>
                  <input aria-label="Name" />
                  <button type="button" onClick={(event) => setAnchor(event.currentTarget)}>
                    Farbe
                  </button>
                  <AnchoredPopover anchor={anchor()} onClose={() => setAnchor()} label="Farbe">
                    <input aria-label="Ton" />
                  </AnchoredPopover>
                </Dialog>
              </Show>
              <List>
                <For each={headings}>{(heading) => <Row lines={[heading]} icon="hash" />}</For>
              </List>
            </Section>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
