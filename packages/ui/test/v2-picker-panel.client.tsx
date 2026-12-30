import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Check, ColorInput, Dialog, Field, IconInput, Input, Popover, Setting } from "../src/v2";

// A picker of a colour or an icon in every place it may stand: on a page, in a panel, in a dialog, a large dialog in
// columns, a panel in a dialog, and settings in a dialog. Only made-up data.

declare global {
  interface Window {
    __k2PanelPicked?: string[];
    __k2Hide?: (gone: boolean) => void;
    __k2Busy?: (busy: boolean) => void;
    __k2Close?: () => void;
    __k2Built?: number;
    __k2Say?: (words: string | undefined) => void;
    __k2Above?: (more: boolean) => void;
    __k2Under?: (words: { hint?: string; error?: string }) => void;
  }
}

const swatches = [{ value: "#ef4444", label: "Signal" }, { value: "#111827", label: "Ink" }, "#2563eb"];
const icons = [
  { value: "book", label: "Book" },
  { value: "truck", label: "Truck" },
];
window.__k2PanelPicked = [];
window.__k2Built = 0;
const pick = (value: string | null) => window.__k2PanelPicked?.push(value ?? "");

const Look = (props: { fill?: boolean }) => {
  window.__k2Built = (window.__k2Built ?? 0) + 1;
  const [fill, setFill] = createSignal("#2563eb");
  const [icon, setIcon] = createSignal<string | null>("ti ti-book");
  const [gone, setGone] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  window.__k2Hide = setGone;
  window.__k2Busy = setBusy;
  return (
    <>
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
        <For each={Array.from({ length: 12 }, (_, index) => index + 1)}>
          {(line) => (
            <Field label={`Line ${line}`}>
              <Input value="" />
            </Field>
          )}
        </For>
      </Show>
    </>
  );
};

const App = () => {
  const [dialog, setDialog] = createSignal<"label" | "stage" | "settings" | "rule" | "pair">();
  const [corner, setCorner] = createSignal(false);
  const [more, setMore] = createSignal(false);
  const [status, setStatus] = createSignal<string>();
  const [under, setUnder] = createSignal<{ hint?: string; error?: string }>({});
  const [last, setLast] = createSignal(false);
  window.__k2Say = setStatus;
  const [above, setAbove] = createSignal(false);
  window.__k2Under = setUnder;
  window.__k2Above = setAbove;
  window.__k2Close = () => {
    setCorner(false);
    setDialog(undefined);
  };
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
        <Button onClick={() => setDialog("label")}>New label</Button>
        <Button onClick={() => setDialog("stage")}>Large</Button>
        <Button onClick={() => setDialog("settings")}>Settings</Button>
        <Button onClick={() => setDialog("rule")}>New rule</Button>
        <Button onClick={() => setDialog("pair")}>Pairs</Button>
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
      <Dialog
        title="New label"
        open={dialog() === "label"}
        onOpenChange={(open) => setDialog(open ? "label" : undefined)}
        foot={<Button onClick={() => setDialog(undefined)}>Save</Button>}
      >
        <Field label="Name">
          <Input value="Market" />
        </Field>
        <Field label="Colour">
          <ColorInput swatches={swatches} value="#2563eb" onChange={pick} />
        </Field>
        <Field label="Note">
          <Input value="" />
        </Field>
        <Popover label="More" title="More" content={<Look />} />
        <Field label="Label icon" hint="Stands before the name">
          <IconInput value="" onChange={pick} />
        </Field>
      </Dialog>
      <Dialog title="Large" stage open={dialog() === "stage"} onOpenChange={(open) => setDialog(open ? "stage" : undefined)} foot={null}>
        <Field label="Stage colour">
          <ColorInput compact swatches={swatches} value="#2563eb" onChange={pick} />
        </Field>
        <Field label="Stage icon">
          <IconInput value="ti ti-book" options={icons} onChange={pick} />
        </Field>
      </Dialog>
      <Dialog
        title="New rule"
        open={dialog() === "rule"}
        onOpenChange={(open) => setDialog(open ? "rule" : undefined)}
        status={status()}
        foot={<Button onClick={() => setDialog(undefined)}>Save</Button>}
      >
        <Show when={above()}>
          <For each={["Loaded one", "Loaded two", "Loaded three"]}>
            {(name) => (
              <Field label={name}>
                <Input value="" />
              </Field>
            )}
          </For>
        </Show>
        <Field label="Name">
          <Input value="Weekly" />
        </Field>
        <Check label="More choices" checked={more()} onChange={setMore} />
        <Show when={more()}>
          <For each={["First", "Second", "Third"]}>
            {(name) => (
              <Field label={name}>
                <Input value="" />
              </Field>
            )}
          </For>
          <Field.Row>
            <Field label="Short name">
              <Input value="" />
            </Field>
            <Field label="Half icon" {...under()}>
              <IconInput value="" onChange={pick} />
            </Field>
          </Field.Row>
          <Field.Row>
            <Field label="Half colour" {...under()}>
              <ColorInput value="#2563eb" onChange={pick} />
            </Field>
            <Field label="Long name of the other half, which needs two lines" {...under()}>
              <Input value="" />
            </Field>
          </Field.Row>
        </Show>
        <Field label="Rule icon" {...under()}>
          <IconInput value="" onChange={pick} />
        </Field>
        <Field label="Rule colour">
          <ColorInput swatches={swatches} value="#2563eb" onChange={pick} />
        </Field>
        <Check label="Even more" checked={last()} onChange={setLast} />
        <Show when={last()}>
          <For each={["Fourth", "Fifth", "Sixth"]}>
            {(name) => (
              <Field label={name}>
                <Input value="" />
              </Field>
            )}
          </For>
        </Show>
      </Dialog>
      {/* the rows that share their lines: two pickers side by side, a row with an end, the one field of a Field.Swap */}
      <Dialog title="Pairs" open={dialog() === "pair"} onOpenChange={(open) => setDialog(open ? "pair" : undefined)} foot={null}>
        <Field.Row>
          <Field label="Left icon" {...under()}>
            <IconInput value="" onChange={pick} />
          </Field>
          <Field label="Right colour" {...under()}>
            <ColorInput value="#2563eb" onChange={pick} />
          </Field>
        </Field.Row>
        <Field.Row end={<Button>Add</Button>}>
          <Field label="End icon" {...under()}>
            <IconInput value="" onChange={pick} />
          </Field>
          <Field label="End name">
            <Input value="" />
          </Field>
        </Field.Row>
        <Field.Row>
          <Field label="Swap name">
            <Input value="" />
          </Field>
          <Field.Swap
            shown="one"
            versions={{
              one: (
                <Field label="Swap icon" {...under()}>
                  <IconInput value="" onChange={pick} />
                </Field>
              ),
            }}
          />
        </Field.Row>
        {/* a narrow pane stacks its rows, and the first field of a row with an end still shares its lines */}
        <div class="k2-pane" style={{ width: "340px" }}>
          <Field.Row end={<Button>Add</Button>}>
            <Field label="Pane icon" {...under()}>
              <IconInput value="" onChange={pick} />
            </Field>
            <Field label="Pane colour" {...under()}>
              <ColorInput value="#2563eb" onChange={pick} />
            </Field>
          </Field.Row>
        </div>
        <Field label="After them">
          <Input value="" />
        </Field>
      </Dialog>
      <Dialog title="Settings" open={dialog() === "settings"} onOpenChange={(open) => setDialog(open ? "settings" : undefined)} foot={null}>
        <Setting label="Accent" hint="On every page" name="accent">
          <ColorInput compact swatches={swatches} value="#2563eb" onChange={pick} />
        </Setting>
        <Setting label="Sign" name="sign">
          <IconInput value="ti ti-book" onChange={pick} />
        </Setting>
      </Dialog>
    </LocaleProvider>
  );
};
const root = document.getElementById("root");
if (root) render(() => <App />, root);
