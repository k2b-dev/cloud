import { batch, createSignal, For, Index, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, DateInput, Dialog, Disclosure, Field, Input, Menu, Pane, Select, Text, Workspace } from "../src/v2";

// A dialog whose content and status change in every order (dialog-height.browser.test.ts). `__k2ShowDialog` draws it anew in a
// state, `__k2ChangeDialog` changes that state in one update. A picture, a text in a font of its own (`Late`) and a part that a
// press opens stand for content whose size no one sets; `popups` adds a list, a date and a menu that open over the dialog.

export type State = {
  /** How many fields there are; one stands for what shows while the rest loads. */
  fields: number;
  /** The field of several lines, by its place. */
  several?: number;
  /** Its value, as a script fills it in; "Wert" without it. */
  filled?: string;
  /** A list, a date and a menu at the end. */
  popups?: boolean;
  /** A line under the second field, as a check that failed says it. */
  error?: boolean;
  /** Words under the fields. */
  note?: boolean;
  /** A picture whose size is known once it has loaded. */
  picture?: boolean;
  /** Words in the font `Late`. */
  letters?: boolean;
  /** A part that opens, by whether it is open. */
  group?: boolean;
  status?: string;
  /** The buttons of the foot; "Abbrechen" and "Senden" without it. */
  buttons?: string[];
};

declare global {
  interface Window {
    __k2ShowDialog: (state: State) => void;
    __k2ChangeDialog: (change: Partial<State>) => void;
  }
}

const words = "Der Antrag geht an die Leitung und danach an die Buchhaltung. Beide sehen die Begründung und die Anlagen.";
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120" fill="#8aa"/></svg>';

const root = document.getElementById("root");
if (!root) throw new Error("dialog-height: #root is missing");
let close: (() => void) | undefined;

window.__k2ShowDialog = (start) => {
  close?.();
  const [state, setState] = createSignal(start);
  const [place, setPlace] = createSignal("");
  window.__k2ChangeDialog = (change) => batch(() => setState((now) => ({ ...now, ...change })));
  close = render(
    () => (
      <Workspace>
        <Pane label="Anträge">
          <Text>Antrag 2611-042</Text>
        </Pane>
        <Dialog
          title="Antrag ändern"
          open
          onOpenChange={() => undefined}
          status={state().status}
          foot={
            <For each={state().buttons ?? ["Abbrechen", "Senden"]}>
              {(name, index) => <Button variant={index() ? "primary" : undefined}>{name}</Button>}
            </For>
          }
        >
          {/* rows keep their elements by place, so the field in use keeps the focus while others come and go */}
          <Index each={Array.from({ length: state().fields })}>
            {(_, index) => (
              <Field
                name={`field-${index}`}
                label={`Angabe ${index + 1}`}
                error={index === 1 && state().error ? "Bitte prüfen." : undefined}
              >
                <Input value={(index === state().several && state().filled) || "Wert"} multiline={index === state().several} />
              </Field>
            )}
          </Index>
          <Show when={state().popups}>
            <Field name="place" label="Ort">
              <Select
                options={[1, 2, 3, 4, 5].map((number) => ({ value: `${number}`, label: `Ort ${number}` }))}
                value={place()}
                onChange={setPlace}
              />
            </Field>
            <Field name="day" label="Tag">
              <DateInput value="2026-12-15" />
            </Field>
            <Menu label="Mehr" items={[{ label: "Kopieren" }, { label: "Drucken" }, { label: "Teilen" }]} />
          </Show>
          <Show when={state().group !== undefined}>
            <Disclosure title="Weitere Angaben" open={state().group} onOpenChange={(group) => window.__k2ChangeDialog({ group })}>
              <Text>{words}</Text>
            </Disclosure>
          </Show>
          <Show when={state().letters}>
            <p style={{ margin: "0 20px", font: "16px Late, sans-serif" }}>{words}</p>
          </Show>
          <Show when={state().note}>
            <Text>{words}</Text>
          </Show>
          <Show when={state().picture}>
            <img alt="Anlage" style={{ "align-self": "center" }} src={`data:image/svg+xml,${encodeURIComponent(svg)}`} />
          </Show>
        </Dialog>
      </Workspace>
    ),
    root,
  );
};
