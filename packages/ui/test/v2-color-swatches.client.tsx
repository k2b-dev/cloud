import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { ColorInput, Field, Pane, Section, Workspace } from "../src/v2";

// The colour of a space as one of ten colours (ColorInput custom={false}): only the row of swatches, named by its
// field, the chosen one with its ring; what was chosen lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Colour?: string;
  }
}

const colours = ["#2563eb", "#4f46e5", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#15803d", "#0891b2", "#64748b"];
const [colour, setColour] = createSignal("#15803d");
window.__k2Colour = colour();

const root = document.getElementById("root");
if (!root) throw new Error("color-swatches: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einstellungen">
        <Section title="Darstellung">
          <Field label="Farbe" hint="Kennzeichnet den Space, sein Board und seine Termine.">
            <ColorInput
              custom={false}
              swatches={colours}
              value={colour()}
              onChange={(next) => {
                setColour(next);
                window.__k2Colour = next;
              }}
            />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
