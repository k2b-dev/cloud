import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Choice, Dialog, Field, Input, Pane, Picture, Text, Workspace } from "../src/v2";

// A dialog whose foot says what follows from the choice (Dialog status): a short status stands beside the buttons, a
// long one (`__k2SetStatus`) takes a line of its own above them. Words under the amount give the content room it can
// give up while the amount keeps the focus; the purpose under them is a field further down. With `data-wide` on the page
// it is a dialog of picture cards: wide, with nothing to say at first (`__k2SetToned(undefined)`).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetStatus?: (status: string) => void;
    __k2SetToned?: (status: string | undefined) => void;
    __k2SetQuoted?: (status: string) => void;
    __k2Refuse?: (error: string, status: string) => void;
  }
}

const wide = document.documentElement.dataset.wide !== undefined;
const [status, setStatus] = createSignal<string | undefined>(wide ? undefined : "Restbetrag 0,00 €");
// `__k2SetToned`: the status as a failure in its tone, a `Text` as a screen says it
const [toned, setToned] = createSignal(false);
// `__k2SetQuoted`: a status with a width of its own, such as a text that is quoted in full
const [quoted, setQuoted] = createSignal(false);
// `__k2Refuse`: a save refused at the purpose, with words in the foot at the same time
const [refused, setRefused] = createSignal<string>();
window.__k2Refuse = (error, text) => {
  setRefused(error);
  window.__k2SetToned?.(text);
};
window.__k2SetQuoted = (text) => {
  setQuoted(true);
  setStatus(text);
};
window.__k2SetStatus = (text) => {
  setQuoted(false);
  setToned(false);
  setStatus(text);
};
window.__k2SetToned = (text) => {
  setQuoted(false);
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
        wide={wide}
        status={
          quoted() ? (
            <div style={{ width: "min(640px, calc(100vw - 72px))" }}>{status()}</div>
          ) : toned() && status() ? (
            <Text tone="bad">{status()}</Text>
          ) : (
            status()
          )
        }
        foot={
          <>
            <Button>Abbrechen</Button>
            <Button variant="primary">Erfassen</Button>
          </>
        }
      >
        <Show when={wide}>
          <Choice
            cards
            name="way"
            label="Weg"
            value="bank"
            options={[
              { value: "bank", label: "Überweisung", meta: "Der Kunde überweist.", picture: <Picture.Sign icon="building-bank" /> },
              { value: "cash", label: "Bar", meta: "Der Kunde zahlt im Laden.", picture: <Picture.Sign icon="cash" /> },
            ]}
          />
        </Show>
        <Field name="amount" label="Betrag">
          <Input align="end" end="€" value="1.240,50" />
        </Field>
        <Text>
          Die Zahlung wird mit dem Tag des Eingangs gebucht. Ein Rest bleibt als Teilzahlung bei der Rechnung stehen, bis die nächste
          Zahlung kommt oder jemand ihn ausbucht; die Mahnung wartet so lange.
        </Text>
        <Field name="purpose" label="Verwendungszweck" error={refused()}>
          <Input value="RE-2611-042" />
        </Field>
      </Dialog>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
