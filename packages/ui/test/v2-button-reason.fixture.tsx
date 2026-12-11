import { createSignal, Show, Suspense } from "solid-js";
import { Button, Pane, Workspace } from "../src/v2";

/**
 * Disabled buttons with their reason (src/v2/button-reason.browser.test.ts), made on the server and hydrated, or
 * rendered from chunks as in production: a submit button alone in its form with one field (Enter there would send the
 * form without a submit button), one before an enabled submit button (Enter goes to the first submit button), a
 * button inside a Suspense whose fallback can be seen, and one whose reason a test changes (`window.__k2SetReason`;
 * `undefined` enables it) while its tip is on its way.
 */
export const [changing, setChanging] = createSignal<string | undefined>("Erst prüfen");
const BulkAction = () => {
  const [selected, setSelected] = createSignal(false);
  const [applied, setApplied] = createSignal(0);
  return (
    <>
      <label>
        <input type="checkbox" checked={selected()} onChange={(event) => setSelected(event.currentTarget.checked)} />
        Choose item
      </label>
      <Button
        disabled={!selected()}
        reason={selected() ? undefined : "Choose an item first"}
        onClick={() => setApplied((count) => count + 1)}
      >
        Apply selection
      </Button>
      <output data-probe="applied">{applied()}</output>
    </>
  );
};
// Closing the selected record removes its area and clears the reason supplied by that record in the same update.
const RecordAction = () => {
  const [record, setRecord] = createSignal<{ reason: string }>();
  return (
    <>
      <button type="button" onClick={() => setRecord((record) => (record ? undefined : { reason: "Review the record first" }))}>
        Toggle record
      </button>
      <Show when={record()}>
        <section data-probe="record">
          <Button disabled reason={record()?.reason}>
            Save record
          </Button>
        </section>
      </Show>
    </>
  );
};
export const Fixture = () => (
  <Workspace>
    <Pane label="Zahlung">
      <form data-probe="alone" action="/sent">
        <input name="betrag" aria-label="Betrag allein" />
        <Button type="submit" disabled reason="Erst die Zahlung zuordnen">
          Buchen
        </Button>
      </form>
      <form data-probe="first" action="/sent">
        <input name="betrag" aria-label="Betrag mit Entwurf" />
        <Button type="submit" disabled reason="Erst die Zahlung zuordnen">
          Buchen und schließen
        </Button>
        <button type="submit">Entwurf</button>
      </form>
      <Suspense fallback={<span data-probe="fallback">Lädt</span>}>
        <Button disabled reason="Noch nicht freigegeben">
          Freigeben
        </Button>
      </Suspense>
      <Button disabled={changing() !== undefined} reason={changing()}>
        Prüfen
      </Button>
      <BulkAction />
      <RecordAction />
    </Pane>
  </Workspace>
);
