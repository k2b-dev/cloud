import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { boxTones, Chip, type ColorGradient, ColorInput, type ColorInputProps, Field, Pane, Section, Select, Workspace } from "../src/v2";

// The picker of a `ColorInput` with each of its options; every call it makes stands in `window.__k2Heard`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Heard?: string[];
    __k2Set?: (name: string, value: string, gradient?: ColorGradient) => void;
    __k2Lock?: (locked: boolean) => void;
    __k2ColourLate?: (late: boolean) => void;
    __k2ColourAnswer?: (count: number) => void;
    __k2ShowPage?: (shown: boolean) => void;
  }
}

const query = new URLSearchParams(window.location.hash.slice(1));
const swatches = [{ value: "#111827", label: "Ink" }, "#dc2626", "#d97706", "#047857", "#2563eb", "#7c3aed"];
const heard: string[] = [];
window.__k2Heard = heard;
const setters = new Map<string, (value: string, gradient?: ColorGradient) => void>();
window.__k2Set = (name, value, gradient) => setters.get(name)?.(value, gradient);
const [locked, setLocked] = createSignal(false);
window.__k2Lock = setLocked;
/** What an application that is late still has to pass back, each thing it was told by itself. */
const waiting: (() => void)[] = [];
let late = false;
window.__k2ColourLate = (on) => {
  late = on;
};
window.__k2ColourAnswer = (count) => {
  for (const take of waiting.splice(0, count)) take();
};
const answer = (take: () => void) => void (late ? waiting.push(take) : take());
const [shown, setShown] = createSignal(true);
window.__k2ShowPage = setShown;

const Colour = (
  props: Omit<ColorInputProps, "value" | "gradient" | "onGradientChange"> & {
    name: string;
    start: string;
    startGradient?: ColorGradient;
    gradients?: boolean;
  },
) => {
  const [value, setValue] = createSignal(props.start);
  const [gradient, setGradient] = createSignal(props.startGradient);
  setters.set(props.name, (next, nextGradient) => {
    setValue(next);
    setGradient(nextGradient);
  });
  const { start: _start, startGradient: _gradient, gradients, ...rest } = props;
  return (
    <ColorInput
      {...rest}
      value={value()}
      onChange={(next) => {
        heard.push(`${props.name} change ${next}`);
        answer(() => setValue(next));
      }}
      onCommit={(next) => heard.push(`${props.name} save ${next}`)}
      disabled={props.disabled || locked()}
      {...(gradients && {
        get gradient() {
          return gradient();
        },
        onGradientChange: (next: ColorGradient | undefined) => {
          heard.push(`${props.name} gradient ${next ? `${next.to} ${next.angle}` : "none"}`);
          answer(() => setGradient(next));
        },
      })}
    />
  );
};

const tagColours = ["#fff59d", "#ffffff", "#000000", "#808080", "#ffff00", "#0000ff", "#047857", "#d97706"];
const boxes: [string, ColorGradient?][] = [
  ["#fff59d"],
  ["#000000"],
  ["#ffffff"],
  ["#000000", { to: "#ffffff", angle: 90 }],
  ["#fff59d", { to: "#1e3a8a", angle: 135 }],
];

const Page = (): JSX.Element => (
  <Workspace>
    <Pane label="Colours">
      <Section title="Pickers">
        <Field label="Plain">
          <Colour name="plain" start="#1d4ed8" />
        </Field>
        <Field label="Row">
          <Colour name="row" start="" none swatches={swatches} />
        </Field>
        <Field label="Fill">
          <Colour name="fill" start="#c2410c" startGradient={{ to: "#e0b100", angle: 130 }} gradients opacity none swatches={swatches} />
        </Field>
        <Colour name="line" start="#2563eb80" label="Line of the box" button="ring" opacity none swatches={swatches}>
          Line
        </Colour>
        <Colour name="dot" start="" label="Colour of the cell" button="dot" none swatches={swatches} />
        <form id="form">
          <Field label="Own">
            <ColorInput name="own" value="#0F766E" />
          </Field>
        </form>
        <form id="began">
          <ColorInput name="faint" label="Faint" value="#0F766E80" />
          <ColorInput name="bare" label="Bare" value="" none compact />
        </form>
        <ColorInput label="Alone" value="#1d4ed8" />
        <Field label="Cut">
          <Colour name="cut" start="#047857" swatches={["#111827", "#7c3aed80"]} />
        </Field>
        <Colour name="pick" start="#2563eb" label="Colour of the series" button="dot" none gradients custom={false} swatches={swatches} />
        <fieldset id="set" style={{ border: "0", margin: "0", padding: "0" }}>
          <Field label="Set">
            <Colour name="set" start="#1d4ed8" />
          </Field>
        </fieldset>
      </Section>
      <Section title="Readable">
        <div id="tags">
          <For each={tagColours}>
            {(color) => (
              <>
                <Chip tag color={color}>
                  Plain tag
                </Chip>
                <Chip tag compact color={color}>
                  Small tag
                </Chip>
              </>
            )}
          </For>
        </div>
        <Field label="Labels">
          <Select
            multiple
            search
            placeholder="Labels"
            value={tagColours}
            options={tagColours.map((color) => ({ value: color, label: `Label ${color}`, color }))}
          />
        </Field>
        <For each={boxes}>
          {([color, gradient]) => {
            const tones = boxTones(color, gradient)?.[query.get("theme") === "dark" ? "dark" : "light"];
            return (
              <div class="box" style={{ background: tones?.background, color: tones?.text, padding: "12px" }}>
                Title of a box
              </div>
            );
          }}
        </For>
      </Section>
    </Pane>
  </Workspace>
);

const root = document.getElementById("root");
if (!root) throw new Error("color-wheel: #root is missing");
render(() => <>{shown() ? <Page /> : null}</>, root);
window.__k2Mounted = true;
