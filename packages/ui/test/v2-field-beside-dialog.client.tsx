import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Dialog, Field, Input, Pane, Popover, SegmentedControl, Text, Workspace } from "../src/v2";

// Two dialogs over a page (test of src/v2/field-beside.browser.test.ts): "Teilen" holds a form of labels beside its
// controls (`Field.Beside`) and is 560 px wide by that alone, "Umbenennen" holds one field over its control and keeps the
// dialog's 480 px; from inside it, "Freigabe" opens a dialog of labels beside its controls over it, and "Optionen" a panel
// with such a form, and the dialog under them keeps its width. The buttons on the page open them. `window.__k2English` names the durations in English.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2English?: boolean;
  }
}

const durations = (
  window.__k2English ? ["1 day", "7 days", "30 days", "90 days", "No expiry"] : ["1 Tag", "7 Tage", "30 Tage", "90 Tage", "Ohne Ende"]
).map((label) => ({ value: label, label }));
const root = document.getElementById("root");
if (!root) throw new Error("field beside dialog: #root is missing");
const [open, setOpen] = createSignal<"share" | "rename" | null>(null);
const close = () => setOpen(null);
const [inner, setInner] = createSignal(false);
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Dateien">
          <Text>Angebot 2026-118.pdf</Text>
          <Button onClick={() => setOpen("share")}>Teilen</Button>
          <Button onClick={() => setOpen("rename")}>Umbenennen</Button>
          <Dialog
            title="Öffentlich teilen"
            open={open() === "share"}
            onOpenChange={(next) => !next && close()}
            foot={<Button variant="primary">Link erstellen</Button>}
          >
            <Field.Beside>
              <Field label="Name">
                <Input value="Angebot 2026-118" />
              </Field>
              <Field label="Gültig">
                <SegmentedControl options={durations} value={durations[1]!.value} onChange={() => {}} wide />
              </Field>
            </Field.Beside>
          </Dialog>
          <Dialog
            title="Umbenennen"
            open={open() === "rename"}
            onOpenChange={(next) => !next && close()}
            foot={<Button variant="primary">Umbenennen</Button>}
          >
            <Field label="Name">
              <Input value="Angebot 2026-118.pdf" />
            </Field>
            <Button onClick={() => setInner(true)}>Freigabe</Button>
            <Popover
              label="Optionen"
              title="Optionen"
              content={
                <Field.Beside>
                  <Field label="Notiz">
                    <Input />
                  </Field>
                </Field.Beside>
              }
            />
            <Dialog
              title="Freigabe"
              open={inner()}
              onOpenChange={(next) => !next && setInner(false)}
              foot={<Button variant="primary">Freigeben</Button>}
            >
              <Field.Beside>
                <Field label="Empfänger">
                  <Input value="Lindqvist" />
                </Field>
              </Field.Beside>
            </Dialog>
          </Dialog>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
