import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import { Inline, TileButton } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    reorderPlaces: () => void;
  }
}

function Demo() {
  const [pressed, setPressed] = createSignal(false);
  const [location, setLocation] = createSignal("Halle");
  const [places, setPlaces] = createSignal(["Halle", "Laden", "Lager"]);
  const [copied, setCopied] = createSignal(false);
  const [template, setTemplate] = createSignal<string>();
  const [opened, setOpened] = createSignal(0);
  window.reorderPlaces = () => setPlaces(["Lager", "Halle", "Laden"]);

  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <TileButton
        icon="file-invoice"
        label="Rechnung"
        description="Für einen Verkauf"
        pressed={pressed()}
        onClick={() => setPressed(!pressed())}
      />
      <div role="radiogroup" aria-label="Ort">
        <Inline wrap>
          <For each={places()}>
            {(place) => (
              <TileButton
                type="radio"
                name="ort"
                value={place}
                icon="map-pin"
                label={place}
                description={location() === place ? "Ausgewählt" : undefined}
                checked={location() === place}
                onChange={(next) => {
                  if (!copied()) setLocation(next);
                }}
              />
            )}
          </For>
          <TileButton type="radio" name="ort" value="disabled" label="Geschlossen" disabled checked={false} onChange={setLocation} />
        </Inline>
      </div>
      <TileButton
        type="checkbox"
        name="copy"
        value="yes"
        label="Kopie"
        icon="copy"
        description="Auch eine Kopie für die Ablage anlegen"
        checked={copied()}
        onChange={setCopied}
      />
      <TileButton
        href="/docs"
        current
        label="Belege"
        description="Alle öffnen"
        icon="files"
        onNavigate={() => {
          setOpened((n) => n + 1);
        }}
      />
      <TileButton
        href="/closed"
        disabled
        label="Archiv"
        icon="archive"
        onNavigate={() => {
          setOpened((n) => n + 1);
        }}
      />
      <TileButton icon="folder" disabled label="Neuer Ordner" onClick={() => setPressed(!pressed())} />
      <TileButton type="checkbox" label="Nur Vorschau" checked={false} onChange={() => {}} />
      <output>{opened()}</output>
      <div role="radiogroup" aria-label="Motiv" class="templates">
        <For each={["Sonne", "Wolke"]}>
          {(name) => (
            <TileButton
              type="radio"
              name="motiv"
              value={name}
              label={name}
              labelHidden
              visual={<span>{name === "Sonne" ? "☀" : "☁"}</span>}
              checked={template() === name}
              onChange={setTemplate}
            />
          )}
        </For>
      </div>
    </form>
  );
}

render(Demo, document.getElementById("root")!);
window.__k2Mounted = true;
