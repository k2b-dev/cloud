import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// A dialog whose foot says what follows from the choice (Dialog status): a short status stands beside the buttons, a
// long one (`__k2SetStatus`) takes a line of its own above them. Words under the amount give the content room it can
// give up while the amount keeps the focus; the purpose under them is a field further down.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetStatus?: (status: string) => void;
    __k2SetToned?: (status: string) => void;
  }
}

const [status, setStatus] = createSignal("Restbetrag 0,00 €");
// `__k2SetToned`: the status as a failure in its tone, a `Text` as a screen says it
const [toned, setToned] = createSignal(false);
window.__k2SetStatus = (text) => {
  setToned(false);
  setStatus(text);
};
window.__k2SetToned = (text) => {
  setToned(true);
  setStatus(text);
};

const root = document.getElementById("root");
if (!root) throw new Error("dialog-status: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Rechnungen">
        <Text>RE-2611-042 · Holzwerk Brandt</Text>
      </Pane>
      <Dialog
        title="Zahlung erfassen"
        open
        onOpenChange={() => undefined}
        status={toned() ? <Text tone="bad">{status()}</Text> : status()}
        foot={
          <>
            <Button>Abbrechen</Button>
            <Button variant="primary">Erfassen</Button>
          </>
        }
      >
        <Field name="amount" label="Betrag">
          <Input align="end" end="€" value="1.240,50" />
        </Field>
        <Text>
          Die Zahlung wird mit dem Tag des Eingangs gebucht. Ein Rest bleibt als Teilzahlung bei der Rechnung stehen, bis die nächste
          Zahlung kommt oder jemand ihn ausbucht; die Mahnung wartet so lange.
        </Text>
        <Field name="purpose" label="Verwendungszweck">
          <Input value="RE-2611-042" />
        </Field>
      </Dialog>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
