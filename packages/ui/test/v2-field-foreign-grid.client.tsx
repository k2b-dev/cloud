import { render } from "solid-js/web";
import { Field, Input, Pane, Workspace } from "../src/v2";

// Two fields side by side in a grid of the app's own (Warenfluss "Einlieferung"), not a `Field.Row`: the one with a hint
// is taller, so the grid stretches its neighbour to the row's height. Both controls stand on the same line.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("field foreign grid: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einlieferung">
        <div data-foreign-grid="" style={{ display: "grid", "grid-template-columns": "1fr 1fr", gap: "12px", padding: "16px" }}>
          <Field label="Lieferschein" hint="Die Nummer steht oben rechts auf dem Schein">
            <Input />
          </Field>
          <Field label="Eingang">
            <Input />
          </Field>
        </div>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
