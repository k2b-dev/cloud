import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Band, Bar, Button, Field, Input, Pane, ProgressTray, Text, useToast, Workspace } from "../src/v2";

// A form with a page of its own that ends in its buttons (`Pane foot`): "Abbrechen" and "Speichern", the page's main
// action, in a workspace that also has a floating main action, which gives way to the foot on the phone.
// `__footShort` keeps two fields, so the content ends high in the column; hooks on `window` show a toast and a ProgressTray.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __footShort?: boolean;
    __foot: { toast: () => void; tray: (on: boolean) => void };
  }
}

const names = window.__footShort
  ? ["Name", "Adresse"]
  : ["Name", "Adresse", "Ansprechpartner", "Telefon", "E-Mail", "Kundennummer", "Lieferweg", "Zahlungsziel", "Notiz", "Zuletzt geprüft"];

/** Hands the page's toast to the test. */
const ToastHook = () => {
  const toast = useToast();
  window.__foot.toast = () => toast("Lieferant angelegt");
  return null;
};

const root = document.getElementById("root");
if (!root) throw new Error("pane-foot: #root is missing");
render(() => {
  const [tray, setTray] = createSignal(false);
  window.__foot = { toast: () => undefined, tray: setTray };
  return (
    <LocaleProvider locale="de">
      <Workspace
        head={<Bar start={<Text type="body">Neuer Lieferant</Text>} />}
        primary={{ label: "Neuer Lieferant", icon: "plus", onClick: () => undefined }}
      >
        <Pane
          label="Neuer Lieferant"
          foot={
            <>
              <Button>Abbrechen</Button>
              <Button variant="primary" type="submit">
                Speichern
              </Button>
            </>
          }
        >
          <Band>
            <For each={names}>
              {(name) => (
                <Field name={name} label={name}>
                  <Input value="" />
                </Field>
              )}
            </For>
          </Band>
          <ToastHook />
          {tray() && (
            <ProgressTray
              title="Belege hochladen"
              icon="upload"
              summary="1 von 3 Dateien · 33 %"
              progress={0.33}
              rows={[{ key: "a", label: "Rechnung 0412.pdf", mark: { icon: "file-type-pdf", color: "#dc2626" }, state: "running" }]}
              open={false}
              onOpenChange={() => undefined}
              announce="1 von 3 Dateien hochgeladen"
            />
          )}
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
