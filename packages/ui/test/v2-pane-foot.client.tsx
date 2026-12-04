import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Band, Bar, Button, Field, Input, List, Pane, ProgressTray, Row, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// A form with a page of its own that ends in its buttons (`Pane foot`): "Abbrechen" and "Speichern", the page's main
// action, in a workspace that also has a floating main action, which gives way to the foot on the phone.
// `__footShort` keeps two fields, so the content ends high in the column; `__footUnsaved` adds an UnsavedBar with one
// change to the form's pane; `__footLayout` places the form: alone in its pane (`pane`), as the open detail beside a
// list (`detail`), in a list's pane while a detail without a foot is open (`hidden`: on the phone the list gives way),
// or in a split beside another pane, one under the other on the phone (`split`). Hooks on `window` show a toast and a
// ProgressTray.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __footShort?: boolean;
    __footUnsaved?: boolean;
    __footLayout?: "pane" | "detail" | "hidden" | "split";
    __foot: { toast: () => void; tray: (on: boolean) => void };
  }
}

const names = window.__footShort
  ? ["Name", "Adresse"]
  : ["Name", "Adresse", "Ansprechpartner", "Telefon", "E-Mail", "Kundennummer", "Lieferweg", "Zahlungsziel", "Notiz", "Zuletzt geprüft"];
const layout = window.__footLayout ?? "pane";
const suppliers = ["Holzhandel Brandt", "Farben Kessler", "Eisenwaren Lutz"];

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
  const foot = () => (
    <>
      <Button>Abbrechen</Button>
      <Button variant="primary" type="submit">
        Speichern
      </Button>
    </>
  );
  const form = () => (
    <>
      <Band>
        <For each={names}>
          {(name) => (
            <Field name={name} label={name}>
              <Input value="" />
            </Field>
          )}
        </For>
      </Band>
      {window.__footUnsaved && <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />}
    </>
  );
  const floating = () => (
    <>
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
    </>
  );
  const list = (children?: JSX.Element) => (
    <List label="Lieferanten">
      <For each={suppliers}>{(name) => <Row icon="building-store" lines={[name, "Lieferant"]} href="#" />}</For>
      {children}
    </List>
  );
  const content = (): JSX.Element => {
    if (layout === "detail")
      return (
        <Pane.Split>
          <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
            {list()}
          </Pane>
          <Pane detail label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()}>
            {form()}
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "hidden")
      return (
        <Pane.Split>
          <Pane label="Neuer Lieferant" width={{ min: 320, default: 400 }} foot={foot()}>
            {form()}
          </Pane>
          <Pane detail label="Holzhandel Brandt" back={{ label: "Neuer Lieferant", href: "#" }}>
            <Band>
              <Text type="body">Holzhandel Brandt liefert seit 2019 Bretter und Leisten.</Text>
            </Band>
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "split")
      return (
        <Pane.Split>
          <Pane label="Neuer Lieferant" foot={foot()}>
            {form()}
            {floating()}
          </Pane>
          <Pane label="Lieferanten">{list()}</Pane>
        </Pane.Split>
      );
    return (
      <Pane label="Neuer Lieferant" foot={foot()}>
        {form()}
        {floating()}
      </Pane>
    );
  };
  return (
    <LocaleProvider locale="de">
      <Workspace
        detail={layout === "detail" || layout === "hidden" ? true : undefined}
        head={<Bar start={<Text type="body">Neuer Lieferant</Text>} />}
        primary={{ label: "Neuer Lieferant", icon: "plus", onClick: () => undefined }}
      >
        {content()}
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
