import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Band, Bar, Button, Field, Input, List, Pane, Row, SelectionBar, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// The toasts on the stack of what stands at the bottom of a column, also on a wide screen: a form whose page ends in its
// buttons (`Pane foot`, marked to stand fixed on the phone, `#foot`; `#short` with two fields), a list with entries
// chosen (`SelectionBar`, `#select`), a form with a change that waits (`UnsavedBar`, `#unsaved`), and a page with none
// of them (`#plain`). `__k2StackToast()` shows a toast, `__k2Bottom(on)` shows or hides the bottom line of the page
// (the foot's pane, the chosen entries, the change).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2StackToast: () => void;
    __k2Bottom: (on: boolean) => void;
  }
}

const mode = window.location.hash.slice(1) || "plain";
const fields = mode === "short" ? ["Name", "Adresse"] : Array.from({ length: 14 }, (_, index) => `Angabe ${index + 1}`);
const suppliers = Array.from({ length: 30 }, (_, index) => `Lieferant ${index + 1}`);

const ToastHook = () => {
  const toast = useToast();
  window.__k2StackToast = () => void toast("Lieferant angelegt", { status: "ok" });
  return null;
};

const root = document.getElementById("root");
if (!root) throw new Error("toast-stack: #root is missing");
render(() => {
  const [bottom, setBottom] = createSignal(true);
  window.__k2Bottom = setBottom;
  const form = () => (
    <Band>
      <For each={fields}>
        {(name) => (
          <Field name={name} label={name}>
            <Input value="" />
          </Field>
        )}
      </For>
    </Band>
  );
  return (
    <Workspace>
      <ToastHook />
      <Show when={mode === "foot" || mode === "short"}>
        <Show when={bottom()} fallback={<Pane label="Neuer Lieferant">{form()}</Pane>}>
          <Pane
            label="Neuer Lieferant"
            footFixed
            foot={
              <>
                <Button>Abbrechen</Button>
                <Button variant="primary" type="submit">
                  Speichern
                </Button>
              </>
            }
          >
            {form()}
          </Pane>
        </Show>
      </Show>
      <Show when={mode === "unsaved"}>
        <Pane label="Neuer Lieferant">
          {form()}
          <Show when={bottom()}>
            <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />
          </Show>
        </Pane>
      </Show>
      <Show when={mode === "select"}>
        <Pane label="Lieferanten" head={<Bar start={<Text>Lieferanten</Text>} />}>
          <List label="Lieferanten">
            <For each={suppliers}>{(name) => <Row icon="building-store" lines={[name, "Lieferant"]} href="#" />}</For>
          </List>
          <SelectionBar
            count={bottom() ? 3 : 0}
            onClear={() => setBottom(false)}
            actions={[{ label: "Exportieren", icon: "download", onClick: () => undefined }]}
          />
        </Pane>
      </Show>
      <Show when={mode === "plain"}>
        <Pane label="Neuer Lieferant">{form()}</Pane>
      </Show>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
