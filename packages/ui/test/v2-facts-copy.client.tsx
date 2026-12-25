import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Dialog, Facts, Pane, Section, Workspace } from "../src/v2";
import { Toasts } from "../src/v2/toast";

// Facts with a value to copy, on a page with the page's toaster (`?toaster`) or without one, also inside a dialog.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Page: { locale: "de" | "en"; toaster: boolean };
  }
}

const Iban = () => <Facts items={[{ label: "IBAN", value: "DE00 0000", copy: "DE00 0000" }]} />;
const root = document.getElementById("root");
if (!root) throw new Error("facts-copy: #root is missing");
render(() => {
  const [open, setOpen] = createSignal(false);
  return (
    <LocaleProvider locale={window.__k2Page.locale}>
      <Workspace>
        <Pane label="Konto">
          <Section title="Konto">
            <Iban />
            <Button onClick={() => setOpen(true)}>Mehr</Button>
            <Dialog title="Mehr" open={open()} onOpenChange={setOpen} foot={<Button onClick={() => setOpen(false)}>Fertig</Button>}>
              <Facts items={[{ label: "BIC", value: "XXXXDEXX", copy: "XXXXDEXX" }]} />
            </Dialog>
          </Section>
        </Pane>
      </Workspace>
      {window.__k2Page.toaster ? <Toasts /> : null}
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
