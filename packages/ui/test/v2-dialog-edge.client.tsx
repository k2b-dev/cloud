import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// The edge of a dialog on the page (dialog-edge.browser.test.ts): one dialog over an empty page, and "Ordner wählen"
// opens a smaller one over it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const [open, setOpen] = createSignal(true);
const [over, setOver] = createSignal(false);

const root = document.getElementById("root");
if (!root) throw new Error("dialog-edge: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Dateien">
        <Dialog title="Bericht ablegen" open={open()} onOpenChange={setOpen} foot={<Button variant="primary">Ablegen</Button>}>
          <Field name="name" label="Name">
            <Input value="Bericht" />
          </Field>
          <Field name="note" label="Notiz">
            <Input value="" />
          </Field>
          <Text>Der Bericht liegt danach im Ordner, den du wählst.</Text>
          <Text>Alle mit Zugriff auf den Ordner sehen ihn.</Text>
          <Button onClick={() => setOver(true)}>Ordner wählen</Button>
          <Dialog title="Ordner wählen" open={over()} onOpenChange={setOver} foot={<Button variant="primary">Wählen</Button>}>
            <Text>Projekte</Text>
          </Dialog>
        </Dialog>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
