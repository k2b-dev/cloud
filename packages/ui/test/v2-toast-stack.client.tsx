import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { toast as classicToast } from "../src/feedback/toast";
import { Band, Bar, Button, Field, Input, List, Pane, Row, SelectionBar, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// The toasts on the stack of what stands at the bottom of a column, also on a wide screen. The hash names the page:
// `foot` a form whose page ends in its buttons (`Pane foot`, marked to stand fixed on the phone), `select` a list with
// entries chosen (`SelectionBar`), `unsaved` a form with a change that waits (`UnsavedBar`), `two` two forms side by
// side with their buttons at their ends (the first long, the second of two fields), `plain` none of them; then
// `fields=<n>` the form's length (14 by default) and `late` for a bottom line that shows only once `__k2Bottom(true)`
// asks for it. `__k2StackToast()` shows one more toast, `__k2Bottom(on)` shows or hides the bottom line of the page
// (the foot's pane, the chosen entries, the change).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2StackToast: () => void;
    __k2ClassicFeedback: () => void;
    __k2Bottom: (on: boolean) => void;
  }
}

const [mode = "plain", ...options] = window.location.hash.slice(1).split("&");
const fieldCount = Number(options.find((option) => option.startsWith("fields="))?.slice(7) ?? 14);
const fields = Array.from({ length: fieldCount }, (_, index) => `Angabe ${index + 1}`);
const suppliers = Array.from({ length: 30 }, (_, index) => `Lieferant ${index + 1}`);
const said = ["Lieferant angelegt", "Entwurf gespeichert", "3 Lieferanten exportiert"];

window.__k2ClassicFeedback = () => void classicToast.success("Link kopiert", { duration: 0 });
const ToastHook = () => {
  const toast = useToast();
  let count = 0;
  window.__k2StackToast = () => void toast(said[count++ % said.length]!, { status: "ok" });
  return null;
};

const root = document.getElementById("root");
if (!root) throw new Error("toast-stack: #root is missing");
render(() => {
  const [bottom, setBottom] = createSignal(!options.includes("late"));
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
      <Show when={mode === "foot"}>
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
      <Show when={mode === "two"}>
        <Pane.Split>
          <For each={["Neuer Lieferant", "Neue Marke"]}>
            {(label, index) => (
              <Pane label={label} footFixed foot={<Button variant="primary">Speichern</Button>}>
                <Band>
                  <For each={index() === 0 ? fields : fields.slice(0, 2)}>
                    {(name) => (
                      <Field name={`${label} ${name}`} label={name}>
                        <Input value="" />
                      </Field>
                    )}
                  </For>
                </Band>
              </Pane>
            )}
          </For>
        </Pane.Split>
      </Show>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
