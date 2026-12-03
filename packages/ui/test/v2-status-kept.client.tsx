import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Pane, StatusRow, Text, Workspace } from "../src/v2";

// A status row whose filters hold state of their own (a toggle pressed in place, words typed into a field nobody
// controls) and that shows a selection by turns: the filters stay what they were when the selection ends.
// `window.__kept.select(on)` starts or ends the selection; its box ("all") does the same. `window.__keptSelect` makes
// the row's only filter a native select.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __kept: { select: (on: boolean) => void };
    /** Set before the fixture mounts: the row's only filter is a native select. */
    __keptSelect?: boolean;
  }
}

/** A toggle with its own state, as a filter an app keeps in its component. */
const LocalToggle = () => {
  const [on, setOn] = createSignal(false);
  return (
    <button type="button" class="local-toggle" aria-pressed={on() ? "true" : "false"} onClick={() => setOn(!on())}>
      Nur meine
    </button>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("status kept: #root is missing");
render(() => {
  const [chosen, setChosen] = createSignal(false);
  window.__kept = { select: setChosen };
  return (
    <Workspace>
      <Pane
        label="Liste"
        status={
          <StatusRow
            lead="12 Einträge"
            select={{ label: "Alle Einträge", checked: chosen(), onChange: setChosen }}
            filters={
              window.__keptSelect ? (
                <select class="local-select" aria-label="Lager">
                  <option>Alle Lager</option>
                  <option>Lager Süd</option>
                </select>
              ) : (
                <>
                  {/* a filter out of sight comes first: the focus passes over it */}
                  <button type="button" class="local-hidden" hidden>
                    Versteckt
                  </button>
                  <LocalToggle />
                  <input class="local-text" aria-label="Suche in der Liste" />
                </>
              )
            }
            selection={
              chosen()
                ? {
                    count: "2 ausgewählt",
                    actions: [{ label: "Verschieben", icon: "folder-symlink", onClick: () => {} }],
                    clear: { label: "Auswahl aufheben", onClick: () => setChosen(false) },
                  }
                : undefined
            }
          />
        }
      >
        <Text>Die Liste.</Text>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
