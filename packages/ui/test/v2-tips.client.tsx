import { createEffect, createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, DatePicker, Dialog, Menu, Popover, SegmentedControl } from "../src/v2";

declare global {
  interface Window {
    /** Renames the button "Abspielen". */
    __k2TipsName?: (name: string) => void;
    /** Puts the focus on "Einstellungen" from an effect, as a screen does that shows a failed load. */
    __k2TipsFocus?: () => void;
    /** Takes the button "Abspielen" out of the page, under the pointer. */
    __k2TipsRemove?: () => void;
    /** What the pointer entered and what the tip said, with the time of each. */
    __k2TipsSeen?: { kind: "over" | "tip"; words: string | null; at: number }[];
    /** How long the pointer was on its control each time the tip appeared. */
    __k2TipsWaited?: number[];
  }
}

const rows = Array.from({ length: 120 }, (_, index) => `IN-${1800 + index}`);

function Tips() {
  const [name, setName] = createSignal("Abspielen");
  const [there, setThere] = createSignal(true);
  const [open, setOpen] = createSignal(false);
  const [view, setView] = createSignal("list");
  const [failed, setFailed] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const [ownHint, setOwnHint] = createSignal(false);
  createEffect(() => {
    if (failed()) document.querySelector<HTMLElement>("#bar > button")?.focus();
  });
  window.__k2TipsName = setName;
  window.__k2TipsFocus = () => setFailed(true);
  window.__k2TipsRemove = () => setThere(false);
  return (
    <main style={{ padding: "60px 40px", display: "grid", gap: "24px", "justify-items": "start" }}>
      <div style={{ display: "flex", gap: "8px" }} id="bar">
        <Button variant="ghost" icon="settings" label="Einstellungen" />
        <Button variant="ghost" icon="search" label="Suchen" />
        <Button variant="ghost" icon="eye" label="Öffnen: Beleg 7" tip="Öffnen" />
        <Button variant="ghost" icon="chevron-right" label="Nächste Seite" disabled />
        <Button variant="ghost" icon="lock" label="Freigeben" disabled reason="Erst nach der Prüfung" />
        <Menu label="Weitere Aktionen" items={[{ label: "Umbenennen", onClick: () => {} }]} />
        <Popover label="Einzelheiten" icon="info-circle" content="Zuletzt geprüft am 3. Dezember." />
        <Popover tip="Lädt die Liste neu">
          <Button variant="ghost" icon="refresh" label="Aktualisieren" />
        </Popover>
        <Show when={there()}>
          <Button variant="ghost" icon="player-play" label={name()} />
        </Show>
      </div>
      <div style={{ display: "flex" }} id="cells">
        <For each={["Name", "Ort", "Menge", "Preis", "Frist"]}>
          {(field) => <Button variant="ghost" icon="pencil" label={`Bearbeiten: ${field}`} tip="Doppelklick öffnet das Feld" />}
        </For>
      </div>
      <div style={{ display: "flex", gap: "8px" }} id="words">
        <Button tip="Schickt die Rechnung an den Kunden">Senden</Button>
        <Button tip="Drucken">Drucken</Button>
        <Button title="Strg und S">Sichern</Button>
        <Button onClick={() => setOpen(true)}>Fenster</Button>
      </div>
      {/* controls a screen draws itself, with the browser's own hint */}
      <div style={{ display: "flex", gap: "8px" }} id="hints">
        <button
          type="button"
          id="hint-toggle"
          aria-label={details() ? "Details ausblenden" : "Details zeigen"}
          title={details() ? "Details ausblenden" : "Details zeigen"}
          onClick={() => setDetails(!details())}
        >
          <i class="ti ti-info-circle" />
        </button>
        <a href="#book" id="hint-link" aria-label="Notiz als Buch" title="Als Buch lesen">
          <i class="ti ti-book" />
        </a>
        <a href="#tiles" id="hint-hidden" title="Kacheln">
          <i class="ti ti-grid" />
          <span style={{ position: "absolute", width: "1px", height: "1px", overflow: "hidden" }}>Kacheln</span>
        </a>
        <a href="#name" id="hint-words" title="Tourenplanung KW 48">
          Tourenpl…
        </a>
        <button
          type="button"
          id="hint-own"
          aria-label="Merken"
          title={ownHint() ? undefined : "Merken"}
          onPointerEnter={() => setOwnHint(true)}
        >
          <i class="ti ti-star" />
        </button>
      </div>
      <SegmentedControl
        label="Ansicht"
        value={view()}
        onChange={setView}
        options={[
          { value: "list", label: "Liste", icon: "list", iconOnly: true },
          { value: "board", label: "Tafel", icon: "layout-kanban", iconOnly: true },
        ]}
      />
      <DatePicker label="Fälligkeit" value="2026-12-03" onPick={() => {}} />
      <div id="rows">
        <For each={rows}>
          {(row) => (
            <div style={{ display: "flex", gap: "8px", "align-items": "center" }}>
              {row}
              <Button variant="ghost" icon="eye" label={`Öffnen: ${row}`} tip="Öffnen" />
              <Button variant="ghost" icon="x" label={`Entfernen: ${row}`} tip="Entfernen" />
            </div>
          )}
        </For>
      </div>
      <Dialog open={open()} onOpenChange={setOpen} title="Beleg" foot={<Button onClick={() => setOpen(false)}>Fertig</Button>}>
        Ein Beleg ohne Felder.
      </Dialog>
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("tips: #root is missing");
render(() => <Tips />, root);
