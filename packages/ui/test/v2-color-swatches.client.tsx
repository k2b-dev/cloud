import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, ColorInput, Dialog, Field, Mark, Pane, Section, Workspace } from "../src/v2";

// The colour of a space as one of ten colours (ColorInput custom={false}): only the row of swatches, named by its
// field, square as colours of a thing are, the chosen one with its ring, and the space's mark in the chosen colour before
// them; a second colour that may be none; what was chosen lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Colour?: string;
    __k2Accent?: string;
    __k2AccentCommits?: string[];
    __k2SetAccent?: (value: string) => void;
    __k2Background?: string[];
    __k2Edge?: string[];
    __k2Declined?: string[];
    __k2FillEvents?: string[];
    __k2OpenDialog?: () => void;
    __k2DialogOpen?: () => boolean;
  }
}

const colours = ["#2563eb", "#4f46e5", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#15803d", "#0891b2", "#64748b"];
const [colour, setColour] = createSignal("#15803d");
window.__k2Colour = colour();
// a colour that may be none (`none`): no colour yet
const [accent, setAccent] = createSignal("");
window.__k2Accent = accent();
window.__k2AccentCommits = [];
window.__k2SetAccent = setAccent;
// a colour that may be none and may be any colour (`none` with the picker of an own colour)
const [background, setBackground] = createSignal("");
window.__k2Background = [];
// a colour inside a fieldset the test disables and enables again
const [edge, setEdge] = createSignal("");
window.__k2Edge = [];
window.__k2Declined = [];
const paint = [{ value: "#111827", label: "Schwarz" }, { value: "#ef4444", label: "Rot" }, "#f59e0b", "#22c55e", "#3b82f6", "#ffffff"];
const [fill, setFill] = createSignal("");
window.__k2FillEvents = [];
// a colour that may be none in a dialog: Escape on its code first cancels the edit, then closes the dialog
const [dialog, setDialog] = createSignal(false);
window.__k2OpenDialog = () => setDialog(true);
window.__k2DialogOpen = dialog;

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
              preview={<Mark icon="layout-kanban" color={colour()} />}
              swatches={colours}
              value={colour()}
              onChange={(next) => {
                setColour(next);
                window.__k2Colour = next;
              }}
            />
          </Field>
          <Field label="Akzent">
            <ColorInput
              custom={false}
              none
              name="akzent"
              swatches={colours}
              value={accent()}
              onChange={(next) => {
                setAccent(next);
                window.__k2Accent = next;
              }}
              onCommit={(next) => window.__k2AccentCommits?.push(next)}
            />
          </Field>
          <Field label="Hintergrund">
            <fieldset id="grund" style={{ border: "0", margin: "0", padding: "0", "min-inline-size": "0" }}>
              <ColorInput
                none
                name="hintergrund"
                swatches={colours}
                value={background()}
                onChange={(next) => {
                  setBackground(next);
                  window.__k2Background?.push(next);
                }}
              />
            </fieldset>
          </Field>
          <Field label="Rahmen">
            <ColorInput custom={false} none disabled name="rahmen" swatches={colours} value="" onChange={() => {}} />
          </Field>
          {/* a caller that keeps none whatever is picked: each edit reaches it once */}
          <Field label="Muster">
            <ColorInput
              none
              name="muster"
              swatches={colours}
              value=""
              onChange={(next) => window.__k2Declined?.push(`change ${next}`)}
              onCommit={(next) => window.__k2Declined?.push(`commit ${next}`)}
            />
          </Field>
          {/* colours the picker keeps itself (no onChange): a form's reset brings back where each began */}
          <Field label="Schatten">
            <ColorInput custom={false} none name="schatten" swatches={colours} />
          </Field>
          <Field label="Linie">
            <ColorInput custom={false} none name="linie" swatches={colours} value="#dc2626" />
          </Field>
          <Field label="Kante">
            <fieldset id="gesperrt">
              <ColorInput
                custom={false}
                none
                name="kante"
                swatches={colours}
                value={edge()}
                onChange={(next) => {
                  setEdge(next);
                  window.__k2Edge?.push(next);
                }}
              />
            </fieldset>
          </Field>
        </Section>
        <Section title="Markierungen">
          <Field label="Fläche">
            <ColorInput
              compact
              none
              name="flaeche"
              swatches={paint}
              value={fill()}
              onChange={(value) => {
                window.__k2FillEvents?.push(`change:${value}`);
                setFill(value);
              }}
              onCommit={(value) => window.__k2FillEvents?.push(`commit:${value}`)}
            />
          </Field>
          <Field label="Stift">
            <ColorInput compact name="stift" value="#ef4444" swatches={paint} />
          </Field>
          <Field label="Pinsel">
            <ColorInput compact swatches={paint} custom={false} none />
          </Field>
          <Field label="Schatten">
            <ColorInput compact label="Schattenton" disabled />
          </Field>
        </Section>
        <Dialog
          title="Farbe im Dialog"
          open={dialog()}
          onOpenChange={setDialog}
          foot={
            <Button variant="primary" onClick={() => setDialog(false)}>
              Fertig
            </Button>
          }
        >
          <Field label="Füllung">
            <ColorInput none name="fuellung" swatches={colours} />
          </Field>
        </Dialog>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
