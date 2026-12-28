import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Pane, ProgressTray, SelectionBar, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// A long list in one pane with everything that keeps clear of a floating bar: the upload progress, a toast, the last
// row and, when asked, a fixed foot. `__room.fail(reason)` makes the bar's save or action fail with that reason,
// `__room.count(n)` sets the number it shows. `__room.report(reason)` is a save of the page's own that failed, told to
// the UnsavedBar through `changes.failure`; its own press then fails with `fail`'s reason, or stores without one (test of
// the room, src/v2/bars-room.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __barKind?: "unsaved" | "selection";
    __barFoot?: boolean;
    /** A main action with long words, so the actions only just fit in a wider pane. */
    __barLong?: boolean;
    __room: {
      fail: (reason: string) => void;
      report: (reason?: string) => void;
      count: (count: number) => void;
      toast: () => void;
      locale: (locale: "de" | "en") => void;
    };
  }
}

const rows = Array.from({ length: 60 }, (_, index) => `Zeile ${index + 1}`);

const ToastHook = () => {
  const toast = useToast();
  window.__room.toast = () => toast("Lieferant angelegt", { keep: true, undo: () => {} });
  return null;
};

const root = document.getElementById("root");
if (!root) throw new Error("bars room: #root is missing");
render(() => {
  const [count, setCount] = createSignal(1);
  const [reason, setReason] = createSignal("");
  const [reported, setReported] = createSignal<string>();
  const [locale, setLocale] = createSignal<"de" | "en">("de");
  window.__room = { fail: setReason, report: setReported, count: setCount, toast: () => {}, locale: setLocale };
  const long = () => (locale() === "de" ? "In ein anderes Lager umbuchen" : "Move to a different warehouse");
  const save = async () => {
    if (reported() !== undefined) setReported(reason() || undefined);
    if (reason()) throw new Error(reason());
    setCount(0);
  };
  const discard = () => {
    setReported(undefined);
    setCount(0);
  };
  return (
    <LocaleProvider locale={locale()}>
      <Workspace>
        <Pane
          label="Artikel"
          footFixed={window.__barFoot}
          foot={
            window.__barFoot ? (
              <Button variant="primary" type="submit">
                Anlegen
              </Button>
            ) : undefined
          }
        >
          <For each={rows}>
            {(row) => (
              <div data-row>
                <Text>{row}</Text>
              </div>
            )}
          </For>
          <ToastHook />
          <ProgressTray
            title="Hochladen"
            icon="upload"
            summary="1 von 2 Dateien · 50 %"
            progress={0.5}
            rows={[]}
            open={false}
            onOpenChange={() => {}}
            announce=""
          />
          <Show when={window.__barKind === "selection"} fallback={<UnsavedBar changes={{ count, discard, save, failure: reported }} />}>
            <SelectionBar
              count={count()}
              all={{ total: 12345, selected: false, onSelect: () => {} }}
              actions={[
                {
                  label: window.__barLong ? long() : "Verschieben",
                  icon: "folder-symlink",
                  primary: true,
                  onClick: () => {},
                },
                { label: "Drucken", icon: "printer", onClick: () => {} },
                { label: "Endgültig löschen", icon: "trash", danger: true, onClick: () => {} },
              ]}
              failure={reason() ? { title: "Nicht verschoben", reason: reason(), onRetry: () => {} } : undefined}
              onClear={() => setCount(0)}
            />
          </Show>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
