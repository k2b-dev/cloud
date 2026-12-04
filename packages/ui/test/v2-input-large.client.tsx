import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// The one amount of a payment dialog (Input size="large"): the sum in 24 px figures in a field of 48 px with its unit
// beside it, over an ordinary field for the purpose; a second large field holds a button at its end.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

export const PaymentDialog = () => (
  <Workspace>
    <Pane label="Rechnungen">
      <Text>RE-2611-042 · Holzwerk Brandt</Text>
    </Pane>
    <Dialog
      title="Zahlung erfassen"
      open
      onOpenChange={() => undefined}
      foot={
        <>
          <Button>Abbrechen</Button>
          <Button variant="primary">Erfassen</Button>
        </>
      }
    >
      <Field name="amount" label="Betrag">
        <Input size="large" align="end" end="€" value="1.240,50" inputMode="decimal" />
      </Field>
      <Field name="purpose" label="Verwendungszweck">
        <Input value="RE-2611-042" />
      </Field>
      <Field name="rest" label="Restbetrag">
        <Input size="large" align="end" value="0,00" end={<Button variant="ghost" icon="calculator" label="Ausrechnen" />} />
      </Field>
    </Dialog>
  </Workspace>
);

const root = document.getElementById("root");
if (root) {
  render(() => <PaymentDialog />, root);
  window.__k2Mounted = true;
}
