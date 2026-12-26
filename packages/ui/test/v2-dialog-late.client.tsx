import { batch, createSignal, Index, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// A dialog whose content and status come late (`__k2Set`): `fields` rows stand for what has loaded (one is the
// placeholder), `picture` for a preview whose size is only known once it has loaded. `__k2LateStart` names the first state
// and the labels of the foot; a label that starts with "!" is a red button, the last one is the main action.

type State = { fields?: number; status?: string | null; picture?: boolean; error?: boolean };

declare global {
  interface Window {
    __k2LateStart: State & { foot?: string[]; touch?: boolean };
    __k2Set?: (next: State) => void;
  }
}

const start = window.__k2LateStart;
const [fields, setFields] = createSignal(start.fields ?? 1);
const [status, setStatus] = createSignal(start.status ?? null);
const [picture, setPicture] = createSignal(false);
const [error, setError] = createSignal(false);
window.__k2Set = (next) =>
  batch(() => {
    if (next.fields !== undefined) setFields(next.fields);
    if (next.status !== undefined) setStatus(next.status);
    if (next.picture !== undefined) setPicture(next.picture);
    if (next.error !== undefined) setError(next.error);
  });
const labels = start.foot ?? ["Abbrechen", "Senden"];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300"/></svg>';

const root = document.getElementById("root");
if (!root) throw new Error("dialog-late: #root is missing");
render(
  () => (
    <Workspace touch={start.touch}>
      <Pane label="Anträge">
        <Text>Antrag 2611-042</Text>
      </Pane>
      <Dialog
        title="Vorschau"
        open
        onOpenChange={() => undefined}
        status={status() ?? undefined}
        foot={
          <>
            {labels.map((label, index) => (
              <Button variant={index === labels.length - 1 ? "primary" : undefined} danger={label.startsWith("!")}>
                {label.replace("!", "")}
              </Button>
            ))}
          </>
        }
      >
        {/* rows keep their elements by place, so the field in use keeps the focus while others come and go */}
        <Index each={Array.from({ length: fields() })}>
          {(_, index) => (
            <Field name={`field-${index}`} label={`Angabe ${index + 1}`} error={index === 1 && error() ? "Bitte prüfen." : undefined}>
              <Input value="Wert" />
            </Field>
          )}
        </Index>
        <Show when={picture()}>
          <img
            alt="Vorschau"
            style={{ width: "200px", height: "auto", "align-self": "center" }}
            src={`data:image/svg+xml,${encodeURIComponent(svg)}`}
          />
        </Show>
      </Dialog>
    </Workspace>
  ),
  root,
);
