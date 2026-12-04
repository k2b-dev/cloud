import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Notice, Pane, Row, Section, Workspace } from "../src/v2";

// The office's reminders (Warenfluss "Mahnungen", 390 px): rows behind the page's main action, which cannot be taken
// now. With `__k2Reason` the action says why, as the notice's "Buchen" does. Every deed that runs writes its words to
// `window.__k2Deeds`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Deeds?: string[];
    /** The reason of the disabled main action; without it the action is disabled without one. */
    __k2Reason?: string;
    /** The main action can be taken (not disabled). */
    __k2Enabled?: boolean;
    /** Turns the main action's deed busy or done, as an app's state does. */
    __k2FabBusy?: (busy: boolean) => void;
  }
}

const [busy, setBusy] = createSignal(false);
window.__k2FabBusy = setBusy;

const deed = (words: string) => () => {
  window.__k2Deeds = [...(window.__k2Deeds ?? []), words];
};
const rows = Array.from({ length: 30 }, (_, index) => `Rechnung ${4700 + index}`);

const root = document.getElementById("root");
if (!root) throw new Error("fab disabled: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        primary={{
          label: "Mahnung schreiben",
          icon: "plus",
          disabled: window.__k2Enabled !== true,
          reason: window.__k2Reason,
          busy: busy(),
          onClick: deed("Mahnung schreiben"),
        }}
      >
        <Pane label="Mahnungen">
          <Notice
            tone="warn"
            actions={[{ label: "Buchen", icon: "check", disabled: true, reason: "Erst die Zahlung zuordnen", onClick: deed("Buchen") }]}
          >
            3 Zahlungen sind keiner Rechnung zugeordnet.
          </Notice>
          <Section title="Fällig">
            <For each={rows}>{(row) => <Row lines={[row]} meta="120,00 €" />}</For>
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
