import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  ActionBar,
  Bar,
  Button,
  Dialog,
  List,
  Nav,
  Pane,
  Row,
  Section,
  SelectionBar,
  Text,
  UnsavedBar,
  useToast,
  Workspace,
} from "../src/v2";

// A long list beside its context column (`Pane side`), which wraps below the list where the two have no room beside each
// other, and words for the bar of what is chosen (selection-bar-view.browser.test.ts, #7016). Settings on `window`
// before it mounts.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __side?: {
      locale?: "de" | "en";
      rows?: number;
      sideRows?: number;
      /** A floating bar of the context column itself. */
      own?: "unsaved" | "actions" | "selection" | "foot";
      /** The list alone, its own pane with a fixed foot. */
      single?: boolean;
      /** The words of the main action; `others` are the words of the other actions. */
      main?: string;
      others?: readonly string[];
      /** The server's whole list, which the bar offers to choose. */
      total?: number;
      touch?: boolean;
      /** The list stands in a dialog. */
      dialog?: boolean;
      /** The page without the bar, to compare what a scroll costs. */
      bare?: boolean;
    };
    __pick: (count: number) => void;
    __say: () => void;
    __state: (state: { busy?: boolean; disabled?: boolean; failed?: boolean }) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("selection-side: #root is missing");
const settings = window.__side ?? {};
const ids = (length: number) => Array.from({ length }, (_, index) => index);

function Chosen() {
  const [chosen, setChosen] = createSignal(0);
  const [state, setState] = createSignal<{ busy?: boolean; disabled?: boolean; failed?: boolean }>({});
  window.__pick = setChosen;
  const toast = useToast();
  window.__say = () => toast("Lieferant angelegt", { keep: true });
  window.__state = setState;
  return (
    <>
      <List label="Belege">
        <For each={ids(settings.rows ?? 60)}>{(id) => <Row lines={[`Beleg ${id + 1}`, "4,40 €"]} />}</For>
      </List>
      {settings.bare ? undefined : <Bars chosen={chosen()} state={state()} clear={() => setChosen(0)} />}
    </>
  );
}

function Bars(props: { chosen: number; state: { busy?: boolean; disabled?: boolean; failed?: boolean }; clear: () => void }) {
  const others = () => settings.others ?? ["Verschieben", "Herunterladen"];
  return (
    <>
      <SelectionBar
        count={props.chosen}
        all={settings.total ? { total: settings.total, selected: false, onSelect: () => {} } : undefined}
        actions={[
          {
            label: settings.main ?? "Verbuchen",
            icon: "check",
            primary: true,
            busy: props.state.busy,
            disabled: props.state.disabled,
            reason: props.state.disabled ? "Ein Beleg ist gesperrt." : undefined,
            onClick: () => {},
          },
          ...others().map((label) => ({ label, icon: "folder", onClick: () => {} })),
        ]}
        failure={props.state.failed ? { title: "Nicht verbucht", reason: "Das Konto ist gesperrt.", onRetry: () => {} } : undefined}
        onClear={props.clear}
      />
    </>
  );
}

function Page() {
  return (
    <Workspace
      touch={settings.touch ? { menu: { label: "Menü", onClick: () => {} }, back: { label: "Zurück", onClick: () => {} } } : undefined}
      sidebar={<Nav title="Belege" icon="file" groups={[{ items: [{ icon: "file", label: "Eingang", href: "#", current: true }] }]} />}
      head={<Bar start={<Text type="lead">Eingang</Text>} />}
    >
      {settings.single ? (
        <Pane label="Belege" foot={<Button variant="primary">Speichern</Button>} footFixed>
          <Chosen />
        </Pane>
      ) : settings.dialog ? (
        <Dialog open onOpenChange={() => {}} title="Belege wählen" foot={null}>
          <Pane label="Belege">
            <Chosen />
          </Pane>
        </Dialog>
      ) : (
        <Pane.Split>
          <Pane label="Belege">
            <Chosen />
          </Pane>
          <Pane
            side={{ from: 1100 }}
            label="Auswertungen"
            width={{ min: 300, default: 360 }}
            foot={settings.own === "foot" ? <Button variant="primary">Speichern</Button> : undefined}
            footFixed={settings.own === "foot"}
          >
            <Section title="Zuletzt bezahlt">
              <For each={ids(settings.sideRows ?? 20)}>{(id) => <Row lines={[`Zahlung ${id + 1}`, "Ada Renz · gestern"]} />}</For>
            </Section>
            {settings.own === "unsaved" ? <UnsavedBar changes={{ count: () => 1, discard: () => {}, save: async () => {} }} /> : undefined}
            {settings.own === "actions" ? (
              <ActionBar label="Auswertung" actions={[{ label: "Exportieren", icon: "download", onClick: () => {} }]} />
            ) : undefined}
            {settings.own === "selection" ? (
              <SelectionBar count={2} actions={[{ label: "Drucken", icon: "printer", onClick: () => {} }]} onClear={() => {}} />
            ) : undefined}
          </Pane>
        </Pane.Split>
      )}
    </Workspace>
  );
}
render(
  () => (
    <LocaleProvider locale={settings.locale ?? "de"}>
      <Page />
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
