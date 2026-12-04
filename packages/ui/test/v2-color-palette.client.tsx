import { createSignal, For } from "solid-js";
import { render } from "solid-js/web";
import {
  Chip,
  ColorInput,
  dataColor,
  dataColorOf,
  dataColors,
  dataColorTones,
  Field,
  Mark,
  Pane,
  Section,
  useDataColorNames,
  Workspace,
} from "../src/v2";

// The colour of a base as one of the named data palette (ColorInput custom={false} with the palette's tones): each
// swatch named by its colour in the page's language, with that name as its tip; and a tag chip in every colour, as a
// base's choices show them. What was chosen lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Colour?: string;
  }
}

const [colour, setColour] = createSignal(dataColorTones.emerald.light);
window.__k2Colour = colour();

const Chips = () => {
  const names = useDataColorNames();
  return (
    <div class="palette-chips">
      <For each={dataColors}>
        {(name) => (
          <Chip tag color={dataColor(name)}>
            {names(name)}
          </Chip>
        )}
      </For>
    </div>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("color-palette: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einstellungen">
        <Section title="Darstellung">
          <Field label="Farbe" hint="Kennzeichnet die Base und ihre Tabellen.">
            <ColorInput
              custom={false}
              preview={<Mark icon="table" color={dataColor(dataColorOf(colour()) ?? "blue")} />}
              swatches={dataColors.map((name) => dataColorTones[name].light)}
              value={colour()}
              onChange={(next) => {
                setColour(next);
                window.__k2Colour = next;
              }}
            />
          </Field>
          <Field label="Auswahl">
            <Chips />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
