import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Check, ColorInput, Dialog, Field, IconInput, Input, Popover } from "../src/v2";

// A picker of a colour or an icon on a page, in panels of every kind, in a dialog, and in a panel of that dialog. Only
// made-up data.

declare global {
  interface Window {
    __k2PanelPicked?: string[];
    __k2Hide?: (gone: boolean) => void;
    __k2Busy?: (busy: boolean) => void;
    __k2Close?: () => void;
    /** How often the slide of a sheet that closes was ended early. */
    __k2Cut?: number;
    __k2Built?: number;
    /** Fields that come or go above the pickers, in a panel and in the dialog. */
    __k2Above?: (more: boolean) => void;
    /** How long the stand-in for an on-screen keyboard takes to come or go, in ms. */
    __k2Keyboard?: number;
    /** Every place the content of a panel was scrolled to, in each frame and as the browser says it. */
    __k2Places?: number[];
  }
}

const swatches = [{ value: "#ef4444", label: "Signal" }, { value: "#111827", label: "Ink" }, "#2563eb"];
window.__k2PanelPicked = [];
window.__k2Built = 0;
const pick = (value: string | null) => window.__k2PanelPicked?.push(value ?? "");
const [above, setAbove] = createSignal(false);
window.__k2Above = setAbove;

const Lines = (props: { names: readonly string[] }) => (
  <For each={props.names}>
    {(name) => (
      <Field label={name}>
        <Input value="" />
      </Field>
    )}
  </For>
);
const Loaded = () => (
  <Show when={above()}>
    <Lines names={["Loaded one", "Loaded two", "Loaded three"]} />
  </Show>
);

const names = (word: string) => Array.from({ length: 12 }, (_, index) => `${word} ${index + 1}`);

/** `deep`: lines above the pickers too, so they can stand anywhere in an area that scrolls. */
const Look = (props: { fill?: boolean; deep?: boolean }) => {
  window.__k2Built = (window.__k2Built ?? 0) + 1;
  const [fill, setFill] = createSignal("#2563eb");
  const [icon, setIcon] = createSignal<string | null>("ti ti-book");
  const [gone, setGone] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  window.__k2Hide = setGone;
  window.__k2Busy = setBusy;
  return (
    <>
      <Show when={props.deep}>
        <Lines names={names("Before")} />
      </Show>
      <Loaded />
      <Field label="Title" optional="optional">
        <Input value="" />
      </Field>
      <Show when={!gone()}>
        <Field label="Fill">
          <ColorInput
            compact
            swatches={swatches}
            value={fill()}
            onChange={(value) => {
              setFill(value);
              pick(value);
            }}
          />
        </Field>
        <Field label="Icon">
          <IconInput
            value={icon()}
            disabled={busy()}
            onChange={(value) => {
              setIcon(value);
              pick(value);
            }}
          />
        </Field>
      </Show>
      <Check label="For every box" />
      <Show when={props.fill}>
        <Lines names={names("Line")} />
      </Show>
    </>
  );
};

const App = () => {
  const [dialog, setDialog] = createSignal(false);
  const [corner, setCorner] = createSignal(false);
  window.__k2Close = () => setCorner(false);
  const at = (place: Record<string, string>) => ({ position: "fixed", ...place }) as const;
  return (
    <LocaleProvider locale="en">
      <div style={{ padding: "16px", width: "320px" }}>
        <Field label="Page colour">
          <ColorInput compact swatches={swatches} value="#2563eb" onChange={pick} />
        </Field>
        <Field label="Page icon">
          <IconInput value="ti ti-book" onChange={pick} />
        </Field>
        <Button onClick={() => setDialog(true)}>New label</Button>
      </div>
      <div style={at({ top: "260px", left: "16px" })}>
        <Popover label="Look" title="Look" content={<Look />} />
      </div>
      <div style={at({ bottom: "16px", right: "16px" })}>
        <Popover label="Corner" title="Corner" open={corner()} onOpenChange={setCorner} content={<Look />} />
      </div>
      {/* the room under it and above it is less than a list of icons needs */}
      <div style={at({ top: "50%", left: "50%" })}>
        <Popover label="Middle" title="Middle" content={<Look />} />
      </div>
      <div style={at({ top: "8px", left: "45%" })}>
        <Popover label="Narrow" title="Narrow" width={200} content={<Look />} />
      </div>
      <div style={at({ top: "8px", right: "16px" })}>
        <Popover label="Long" title="Long" foot={<Button>Done</Button>} content={<Look fill />} />
      </div>
      {/* one that scrolls itself, one whose body scrolls, and one with an area of the application that scrolls */}
      <div style={{ ...at({ bottom: "16px", left: "16px" }), display: "flex" }}>
        <Popover label="Deep" title="Deep" content={<Look deep fill />} />
        <Popover label="Foot" title="Foot" foot={<Button>Done</Button>} content={<Look deep fill />} />
        <Popover
          label="Own"
          title="Own"
          foot={<Button>Done</Button>}
          content={
            <div class="own-area" style={{ "max-height": "260px", "overflow-y": "auto" }}>
              <Look deep fill />
            </div>
          }
        />
      </div>
      {/* the pickers stand at the end of what scrolls */}
      <div style={at({ bottom: "64px", left: "16px" })}>
        <Popover label="End" title="End" foot={<Button>Done</Button>} content={<Look deep />} />
      </div>
      <Dialog title="New label" open={dialog()} onOpenChange={setDialog} foot={<Button onClick={() => setDialog(false)}>Save</Button>}>
        <Loaded />
        <Field label="Name">
          <Input value="Market" />
        </Field>
        <Field label="Colour">
          <ColorInput swatches={swatches} value="#2563eb" onChange={pick} />
        </Field>
        <Popover label="More" title="More" content={<Look />} />
        <Field label="Label icon" hint="Stands before the name">
          <IconInput value="" onChange={pick} />
        </Field>
        <Lines names={["Note", "Shelf"]} />
      </Dialog>
    </LocaleProvider>
  );
};
const root = document.getElementById("root");
if (root) render(() => <App />, root);
