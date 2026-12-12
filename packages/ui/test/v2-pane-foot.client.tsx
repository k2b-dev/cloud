import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Band, Bar, Button, Field, Input, List, Pane, ProgressTray, Row, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// A form with a page of its own that ends in its buttons (`Pane foot`): "Abbrechen" and "Speichern", the page's main
// action, in a workspace that also has a floating main action, which gives way to the foot on the phone.
// `__footShort` keeps two fields, so the content ends high in the column; `__footUnsaved` adds an UnsavedBar with one
// change to the form's pane; `__footLayout` places the form: alone in its pane (`pane`), as the open detail beside a
// list (`detail`), in a list's pane while a detail without a foot is open (`hidden`: on the phone the list gives way),
// or in a split beside another pane, one under the other on the phone (`split`). Layouts with several feet, of which
// the app marks the one that stands fixed on the phone (`footFixed`): a marked form in a split inside a list that gives
// way to an open detail without a foot (`nested`); two forms one under the other, the last marked (`two`); a marked open
// detail with a foot around a split whose first pane has one too (`outer`); a list with a foot and, in a split inside
// the page's pane, a sheet with a long form and its marked foot (`sheet`); a marked form whose marked detail opens and
// closes (`toggle`: the common list and detail); the two forms of `two` in a keyed list whose order turns round
// (`reorder`); a list with an UnsavedBar that gives way to an open detail with a marked foot (`unsavedList`); a pane
// whose own foot comes and goes around a marked form (`outerToggle`). `__footBoth` marks both feet of `two`. `__footTop` gives the workspace a `top`, so its
// main column scrolls the page. Hooks on `window` show a toast and a ProgressTray, open the detail of `toggle` (or the
// outer foot of `outerToggle`) and turn the order of `reorder` round.

export type FootLayout =
  | "pane"
  | "detail"
  | "hidden"
  | "split"
  | "nested"
  | "two"
  | "outer"
  | "sheet"
  | "toggle"
  | "reorder"
  | "unsavedList"
  | "outerToggle";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __footShort?: boolean;
    __footTop?: boolean;
    __footUnsaved?: boolean;
    __footLayout?: FootLayout;
    /** marks the first form's foot of `two` too: a second marked foot, which development warns about */
    __footBoth?: boolean;
    __foot: {
      toast: () => void;
      tray: (on: boolean) => void;
      /** marks the first form's foot of `two` too, or takes the mark away */
      both: (on: boolean) => void;
      /** opens the detail of `toggle`, or shows the outer foot of `outerToggle` */
      detail: (on: boolean) => void;
      reverse: () => void;
      /** the changes the UnsavedBar of `__footUnsaved` counts (1 at first) */
      changes: (count: number) => void;
      /** whether that UnsavedBar is there at all */
      unsaved: (on: boolean) => void;
    };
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
  const [detail, setDetail] = createSignal(false);
  const [order, setOrder] = createSignal<readonly ("form" | "contact")[]>(["form", "contact"]);
  const [changes, setChanges] = createSignal(1);
  const [unsaved, setUnsaved] = createSignal(true);
  const [both, setBoth] = createSignal(window.__footBoth === true);
  window.__foot = {
    both: setBoth,
    toast: () => undefined,
    tray: setTray,
    detail: setDetail,
    reverse: () => setOrder((now) => [...now].reverse()),
    changes: setChanges,
    unsaved: setUnsaved,
  };
  const foot = (main = "Speichern") => (
    <>
      <Button>Abbrechen</Button>
      <Button variant="primary" type="submit">
        {main}
      </Button>
    </>
  );
  const form = (fields = names) => (
    <>
      <Band>
        <For each={fields}>
          {(name) => (
            <Field name={name} label={name}>
              <Input value="" />
            </Field>
          )}
        </For>
      </Band>
      {window.__footUnsaved && (
        <Show when={unsaved()}>
          <UnsavedBar changes={{ count: changes, discard: () => undefined, save: async () => undefined }} />
        </Show>
      )}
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
  const contact = ["Vorname", "Nachname", "Durchwahl", "Mobil"];
  const content = (): JSX.Element => {
    if (layout === "reorder") {
      const panes = {
        form: () => (
          <Pane label="Neuer Lieferant" foot={foot()}>
            {form()}
          </Pane>
        ),
        contact: () => (
          <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")} footFixed>
            {form(contact)}
          </Pane>
        ),
      };
      return (
        <Pane.Split>
          <For each={order()}>{(key) => panes[key]()}</For>
        </Pane.Split>
      );
    }
    if (layout === "unsavedList")
      return (
        <Pane.Split>
          <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
            {list()}
            <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />
          </Pane>
          <Pane detail label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()} footFixed>
            {form()}
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "outerToggle")
      return (
        <Pane
          label="Lieferanten"
          foot={
            <Show when={detail()}>
              <Button>Liste speichern</Button>
            </Show>
          }
        >
          <Pane label="Neuer Lieferant" foot={foot()} footFixed>
            {form()}
            {floating()}
          </Pane>
        </Pane>
      );
    if (layout === "nested")
      return (
        <Pane.Split>
          <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
            <Pane.Split>
              <Pane label="Neuer Lieferant" foot={foot()} footFixed>
                {form()}
              </Pane>
              <Pane label="Zuletzt">{list()}</Pane>
            </Pane.Split>
          </Pane>
          <Pane detail label="Holzhandel Brandt" back={{ label: "Lieferanten", href: "#" }}>
            <Band>
              <Text type="body">Holzhandel Brandt liefert seit 2019 Bretter und Leisten.</Text>
            </Band>
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "two")
      return (
        <Pane.Split>
          <Pane label="Neuer Lieferant" foot={foot()} footFixed={both()}>
            {form()}
          </Pane>
          <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")} footFixed>
            {form(contact)}
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "outer")
      return (
        <Pane.Split>
          <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
            {list()}
          </Pane>
          <Pane detail label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()} footFixed>
            <Pane.Split>
              <Pane label="Ansprechpartner" foot={foot("Kontakt speichern")}>
                {form(contact)}
              </Pane>
              <Pane label="Zuletzt">{list()}</Pane>
            </Pane.Split>
            {form()}
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "sheet")
      return (
        <Pane label="Lieferanten" foot={foot("Liste speichern")}>
          <Pane.Split>
            <Pane label="Lieferanten">{list()}</Pane>
            <Pane detail phone="sheet" label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()} footFixed>
              {form()}
              {floating()}
            </Pane>
          </Pane.Split>
        </Pane>
      );
    if (layout === "toggle")
      return (
        <Pane.Split>
          <Pane label="Neuer Lieferant" width={{ min: 320, default: 400 }} foot={foot()} footFixed>
            {form()}
            {floating()}
          </Pane>
          <Show when={detail()}>
            <Pane detail label="Ansprechpartner" back={{ label: "Neuer Lieferant", href: "#" }} foot={foot("Kontakt speichern")} footFixed>
              {form(contact)}
            </Pane>
          </Show>
        </Pane.Split>
      );
    if (layout === "detail")
      return (
        <Pane.Split>
          <Pane label="Lieferanten" width={{ min: 320, default: 400 }}>
            {list()}
          </Pane>
          <Pane detail label="Neuer Lieferant" back={{ label: "Lieferanten", href: "#" }} foot={foot()} footFixed>
            {form()}
            {floating()}
          </Pane>
        </Pane.Split>
      );
    if (layout === "hidden")
      return (
        <Pane.Split>
          <Pane label="Neuer Lieferant" width={{ min: 320, default: 400 }} foot={foot()} footFixed>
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
          <Pane label="Neuer Lieferant" foot={foot()} footFixed>
            {form()}
            {floating()}
          </Pane>
          <Pane label="Lieferanten">{list()}</Pane>
        </Pane.Split>
      );
    return (
      <Pane label="Neuer Lieferant" foot={foot()} footFixed>
        {form()}
        {floating()}
      </Pane>
    );
  };
  return (
    <LocaleProvider locale="de">
      <Workspace
        detail={["detail", "hidden", "nested", "outer", "toggle", "unsavedList"].includes(layout) ? true : undefined}
        top={window.__footTop ? <Text type="body">Lieferanten werden nach dem Speichern geprüft.</Text> : undefined}
        head={<Bar start={<Text type="body">Neuer Lieferant</Text>} />}
        primary={{ label: "Neuer Lieferant", icon: "plus", onClick: () => undefined }}
      >
        {content()}
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
