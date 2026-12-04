import { For } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Pane, Row, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// A list longer than the phone with the page's main action floating over it, as Weather's places or a mail list: one
// pane alone, or (`__k2Split`) two panes of a split that stand one under the other on the phone. The test scrolls to the
// end and reads whether the floating action leaves the last row readable.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Two panes of a split instead of one pane. */
    __k2Split?: boolean;
    /** A list beside the empty place of its reader, as Mail's list while no mail is open. */
    __k2EmptyReader?: boolean;
    /** Changes wait to be saved: the pane's UnsavedBar shows. */
    __k2Unsaved?: boolean;
    /** Shows a toast, as a page does after a deed. */
    __k2FabToast?: () => void;
  }
}

const rows = Array.from({ length: 30 }, (_, index) => `Eintrag ${index + 1}`);
const unsaved = window.__k2Unsaved === true;
/** Hands the page's toast to the test. */
const ToastHook = () => {
  const toast = useToast();
  window.__k2FabToast = () => toast("Auftrag gespeichert");
  return null;
};
const list = (label: string) => (
  <Pane label={label}>
    <For each={rows}>{(row) => <Row lines={[`${label} · ${row}`]} meta="80 %" />}</For>
    {unsaved && <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />}
    <ToastHook />
  </Pane>
);
const split = window.__k2Split === true;
const reader = window.__k2EmptyReader === true;

const root = document.getElementById("root");
if (!root) throw new Error("fab room: #root is missing");
render(
  () => (
    <Workspace
      head={<Bar start={<Text type="lead">Liste</Text>} />}
      primary={{ label: "Ort hinzufügen", icon: "plus" }}
      detail={reader ? true : undefined}
    >
      {reader ? (
        <Pane.Split>
          <Pane label="Posteingang" width={{ min: 320, default: 432 }}>
            <For each={rows}>{(row) => <Row lines={[`Posteingang · ${row}`]} meta="09:14" />}</For>
          </Pane>
        </Pane.Split>
      ) : split ? (
        <Pane.Split>
          {list("Erste")}
          {list("Zweite")}
        </Pane.Split>
      ) : (
        list("Liste")
      )}
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
