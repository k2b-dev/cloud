import { createSignal, For, Match, Show, Switch } from "solid-js";
import { createStore } from "solid-js/store";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, confirm, Dialog, Field, Input, List, Menu, Pane, Row, Text, UnsavedBar, Workspace } from "../src/v2";

// A dialog that collects changes and saves them as a whole, with an `UnsavedBar` as the line of its foot
// (unsaved-dialog.browser.test.ts). A test sets `__k2Setup` before the script runs and then works the dialog as a person
// does, or through `__k2Line`. `__k2Hits` names every button that was pressed.

export type Setup = {
  locale?: "de" | "en";
  /** How many people the list shows; the last field stands under them. */
  rows?: number;
  /** What stands in the line while nothing is open: the button "Schließen", nothing (`false`) or these words. */
  idle?: false | string;
  /** The number and its words open the list of changes. */
  show?: boolean;
  /** The bar stands in the pane of a page, with the same options. */
  page?: boolean;
  /** While nothing is open the application shows its own, ordinary button instead of the line. */
  own?: boolean;
  /** The words at the start of the dialog's foot. */
  status?: string;
  /** The way to another task at the start of the foot. */
  aside?: string;
  /** Other buttons of the application beside the line. */
  more?: readonly string[];
  /** An element of the application's own in the foot: around the bar, or around the other buttons beside it. */
  wrap?: "div" | "form" | "more";
  /** The dialog asks before it closes with open changes. */
  asks?: boolean;
  wide?: boolean;
  touch?: boolean;
};

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Setup?: Setup;
    __k2Hits?: string[];
    __k2Line?: {
      /** How many changes are open, beside the one the field "Notiz" makes. */
      count: (value: number) => void;
      /** What the next saves answer: a reason refuses them, `null` stores. */
      refuse: (reason: string | null) => void;
      /** How long a save takes; with `null` it runs until the next call. */
      takes: (ms: number | null) => void;
      /** The application saves by itself and reports why that failed. */
      report: (reason: string | undefined) => void;
      /** How many people the list shows: rows that come or go by themselves. */
      rows: (value: number) => void;
      /** Another foot in the same page: what it does not name stays. */
      setup: (next: Setup) => void;
    };
  }
}

const people = ["Jonas Reuter", "Ida Winter", "Mats Lindqvist", "Femke de Boer", "Noor Haddad", "Emil Sommer"];

const root = document.getElementById("root");
if (!root) throw new Error("unsaved dialog: #root is missing");
const [setup, change] = createStore<Setup>(window.__k2Setup ?? {});
const hits: string[] = [];
window.__k2Hits = hits;

const App = () => {
  const en = setup.locale === "en";
  const [note, setNote] = createSignal("");
  const [count, setCount] = createSignal(0);
  const [rows, setRows] = createSignal(setup.rows ?? 4);
  const [reason, setReason] = createSignal<string>();
  const [open, setOpen] = createSignal(true);
  // what a page opens above itself
  const [above, setAbove] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  let refused: string | null = null;
  let ms: number | null = 50;
  const held: Array<() => void> = [];
  const step = () =>
    new Promise<void>((done) => {
      if (ms === null) held.push(done);
      else setTimeout(done, ms);
    });
  const changes = {
    count: () => count() + (note() ? 1 : 0),
    discard: () => {
      hits.push("discard");
      setCount(0);
      setNote("");
      setReason(undefined);
    },
    save: async () => {
      hits.push("save");
      setSaving(true);
      try {
        await step();
        if (refused !== null) throw new Error(refused);
        // one after the other, before the save answers
        setCount(0);
        setNote("");
        await step();
      } finally {
        setSaving(false);
      }
    },
    failure: reason,
  };
  window.__k2Line = {
    count: setCount,
    refuse: (value) => {
      refused = value;
    },
    takes: (value) => {
      ms = value;
      for (const done of held.splice(0)) done();
    },
    report: setReason,
    rows: setRows,
    setup: change,
  };
  const close = () => {
    hits.push("close");
    setOpen(false);
  };
  const Line = () => (
    <UnsavedBar
      changes={changes}
      idle={
        setup.idle === false || setup.own ? undefined : setup.idle ? (
          <Text>{setup.idle}</Text>
        ) : (
          <Button onClick={close}>{en ? "Close" : "Schließen"}</Button>
        )
      }
      onShow={setup.show ? () => hits.push("show") : undefined}
    />
  );
  const Foot = () => (
    <Show
      when={!setup.own || changes.count() > 0 || saving() || reason()}
      fallback={<Button onClick={close}>{en ? "Close" : "Schließen"}</Button>}
    >
      <Switch fallback={<Line />}>
        <Match when={setup.wrap === "div"}>
          <div>
            <Line />
          </div>
        </Match>
        <Match when={setup.wrap === "form"}>
          <form style={{ display: "flex" }}>
            <Line />
          </form>
        </Match>
      </Switch>
    </Show>
  );
  const More = () => <For each={setup.more}>{(label) => <Button onClick={() => hits.push("more")}>{label}</Button>}</For>;
  const Content = () => (
    <>
      <List label={en ? "Access" : "Zugriff"}>
        <For each={Array.from({ length: rows() }, (_, index) => index)}>
          {(index) => <Row lines={[people[index % people.length]!, `person-${index + 1}@example.org`]} />}
        </For>
      </List>
      <Field name="note" label={en ? "Note" : "Notiz"}>
        <Input value={note()} onInput={setNote} />
      </Field>
    </>
  );
  return (
    <LocaleProvider locale={setup.locale ?? "de"}>
      <Workspace touch={setup.touch}>
        <Pane label="Umbau">
          <Show when={setup.page} fallback={<Text>Umbau</Text>}>
            <Content />
            <Button onClick={() => setAbove(true)}>Hinweis</Button>
            <Menu label="Mehr" items={[{ label: "Drucken", onClick: () => hits.push("print") }]} />
            <Dialog title="Hinweis" open={above()} onOpenChange={setAbove} foot={<Button onClick={() => setAbove(false)}>Fertig</Button>}>
              <Text>Am Freitag ist geschlossen.</Text>
            </Dialog>
            <Line />
          </Show>
        </Pane>
        <Show when={!setup.page}>
          <Dialog
            title={en ? "Access to Library rebuild" : "Zugriff auf Umbau Bücherei"}
            open={open()}
            onOpenChange={(next) => {
              if (next) return;
              if (!setup.asks || changes.count() === 0) return close();
              void confirm({ title: "Ohne Speichern schließen?", confirm: "Schließen", danger: true }).then((yes) => {
                if (yes) close();
              });
            }}
            wide={setup.wide}
            status={setup.status}
            footStart={setup.aside ? <Button variant="text">{setup.aside}</Button> : undefined}
            foot={
              <>
                <Show when={setup.wrap === "more"} fallback={<More />}>
                  <div style={{ display: "flex" }}>
                    <More />
                  </div>
                </Show>
                <Foot />
              </>
            }
          >
            <Content />
          </Dialog>
        </Show>
      </Workspace>
    </LocaleProvider>
  );
};
render(() => <App />, root);
window.__k2Mounted = true;
