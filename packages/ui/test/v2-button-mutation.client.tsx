import { mutation } from "@k2b/stdlib/solid";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Canvas, Pane, Workspace } from "../src/v2";

declare global {
  interface Window {
    __buttonMutation: {
      state: () => { status: string; actions: number; clicks: number; submissions: number; runs: number };
      trigger: () => Promise<import("@k2b/stdlib/solid").MutationOutcome>;
      before: () => void;
      finish: (outcome: "success" | "error") => void;
      abort: () => void;
      copy: (copy: string | false) => void;
      unmount: () => void;
      names: () => string[];
      select: (name: string) => void;
      disable: (disabled: boolean) => void;
      occupy: (busy: boolean) => void;
    };
  }
}

const main = async () => {
  const mode = window.location.hash.slice(1);
  const [copy, setCopy] = createSignal<string | false | undefined>(
    mode === "silent" ? false : mode === "custom" ? "Nicht gespeichert" : undefined,
  );
  const [shown, setShown] = createSignal(true);
  const [selected, setSelected] = createSignal("A");
  const [disabled, setDisabled] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let before: (() => void) | undefined;
  let resolve: ((value: string) => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  let actions = 0;
  let clicks = 0;
  let submissions = 0;
  let runs = 0;
  const names: string[] = [];
  const save = mutation.create({
    now: () => 1_798_761_600_000,
    onBefore:
      mode === "settled"
        ? undefined
        : () =>
            new Promise<void>((done) => {
              before = done;
            }),
    mutation: (vars: { name: string }) => {
      if (mode === "settled") return Promise.reject(new Error("old failure"));
      runs++;
      names.push(vars.name);
      return new Promise<string>((done, fail) => {
        resolve = () => done(vars.name);
        reject = fail;
      });
    },
  });
  const action = () => {
    actions++;
    return save.mutate({ name: mode === "selection" ? selected() : "Bericht" });
  };

  window.__buttonMutation = {
    state: () => ({ status: save.status(), actions, clicks, submissions, runs }),
    trigger: action,
    before: () => before?.(),
    finish: (outcome) => (outcome === "success" ? resolve?.("Bericht") : reject?.(new Error("save failed"))),
    abort: save.abort,
    copy: setCopy,
    unmount: () => setShown(false),
    names: () => [...names],
    select: setSelected,
    disable: setDisabled,
    occupy: setBusy,
  };

  // A fresh island can bind a mutation that already failed without reporting that old failure on mount.
  if (mode === "settled") {
    await save.mutate({ name: "Alt" });
  }

  const Deed = () => (
    <Show when={shown()}>
      <Button
        mutation={save}
        action={mode === "form" ? undefined : action}
        failed={copy()}
        disabled={disabled()}
        busy={busy()}
        type={mode === "form" ? "submit" : "button"}
        onClick={() => {
          clicks++;
        }}
        variant="primary"
      >
        Speichern
      </Button>
    </Show>
  );
  // Two rows share one mutation, as the delete of every row does; the failure shows the error's own words.
  const Rows = () => (
    <>
      <Deed />
      {["A", "B"].map((name) => (
        <Button mutation={save} action={() => save.mutate({ name })} failed={(error) => error.message}>
          {`Entfernen ${name}`}
        </Button>
      ))}
    </>
  );
  const Form = () => (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submissions++;
        void save.mutate({ name: "Formular" });
      }}
    >
      <label>
        Name <input name="name" />
      </label>
      <Deed />
    </form>
  );
  const root = document.getElementById("root");
  if (!root) throw new Error("button-mutation: #root is missing");
  render(
    () => (
      <LocaleProvider locale={mode === "english" ? "en" : "de"}>
        {mode === "standalone" || mode === "english" ? (
          <Bar start={<Deed />} />
        ) : (
          <Workspace>
            <Pane label="Bericht">
              <Canvas label="Speichern">
                {mode === "form" ? <Form /> : <Bar start={mode === "rows" || mode === "early" ? <Rows /> : <Deed />} />}
              </Canvas>
            </Pane>
          </Workspace>
        )}
      </LocaleProvider>
    ),
    root,
  );
  // A press in the same task as the render: the failure watcher is still loading, so the press must not get lost.
  if (mode === "early")
    [...root.querySelectorAll<HTMLElement>('[data-k2-part="Button"]')].find((button) => button.textContent === "Entfernen B")?.click();
};
void main();
