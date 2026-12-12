import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// A dialog a person works in (dialog-keep.browser.test.ts): "Mehr zeigen" shows a part under the name, as a choice
// shows what it makes, and "Weniger zeigen" takes it away again; a name longer than 12 signs shows a hint under it.
// `__k2Load` adds words before anyone pressed or typed, as content that loads. "Speichern" makes the dialog busy
// until `__k2Finish` answers: a failure is said in the foot, a success closes it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Load?: () => void;
    __k2Finish?: (ok: boolean) => void;
    __k2Closes?: number;
  }
}

const [open, setOpen] = createSignal(true);
const [more, setMore] = createSignal(false);
const [loaded, setLoaded] = createSignal(false);
const [busy, setBusy] = createSignal(false);
const [failed, setFailed] = createSignal(false);
const [name, setName] = createSignal("Werkstatt");
window.__k2Closes = 0;
window.__k2Load = () => setLoaded(true);
window.__k2Finish = (ok) => {
  setBusy(false);
  if (ok) setOpen(false);
  else setFailed(true);
};

const root = document.getElementById("root");
if (!root) throw new Error("dialog-keep: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Grids">
        <Text>Werkstatt</Text>
      </Pane>
      <Dialog
        title="Neue Base"
        open={open()}
        onOpenChange={(next) => {
          if (!next) window.__k2Closes = (window.__k2Closes ?? 0) + 1;
          setOpen(next);
        }}
        busy={busy()}
        status={failed() ? <Text tone="bad">Die Base ließ sich nicht anlegen.</Text> : undefined}
        foot={
          <>
            <Button disabled={busy()} onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
            <Button
              variant="primary"
              busy={busy()}
              onClick={() => {
                setFailed(false);
                setBusy(true);
              }}
            >
              Speichern
            </Button>
          </>
        }
      >
        <Show when={loaded()}>
          <Text>Eine Base hält Tabellen. Alle, denen du Zugriff gibst, sehen sie.</Text>
        </Show>
        <Field name="name" label="Name">
          <Input value={name()} onInput={setName} />
        </Field>
        <Show when={name().length > 12}>
          <Text>Ein langer Name steht im Umschalter gekürzt; die Base heißt trotzdem ganz so.</Text>
        </Show>
        <Button onClick={() => setMore(!more())}>{more() ? "Weniger zeigen" : "Mehr zeigen"}</Button>
        <Show when={more()}>
          <Text>Kunden, Rechnungen und Zahlungen.</Text>
          <Text>Alle Rechnungen, Fälligkeiten.</Text>
          <Text>Finalisierte Rechnungen sind gesperrt und erhalten eine fortlaufende Nummer.</Text>
          <Text>Brutto ist Netto plus USt.</Text>
        </Show>
      </Dialog>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
