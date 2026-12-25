import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Button, CodeField, Dialog, Field, Input, Lightbox, Menu, Pane, Popover, Workspace } from "../src/v2";

// A page of v2 with the dialog "New receipt". It leaves two places, in the pane and in the dialog, to a script of its own
// that carries the surfaces of @k2b/ui (surfaces-above-dialog-v1.client.tsx), as an app and the platform around it do.

declare global {
  interface Window {
    surfacesOfUi?: (place: HTMLElement) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("surfaces above a dialog: #root is missing");

const [open, setOpen] = createSignal(false);
const [viewer, setViewer] = createSignal<"inside" | "outside">();
const [query, setQuery] = createSignal("");
const [words, setWords] = createSignal(false);

const Viewer = (props: { place: "inside" | "outside" }) => (
  <Show when={viewer() === props.place}>
    <Lightbox
      items={[{ name: "Plan", content: () => <p class="plan">Site plan</p> }]}
      index={0}
      onIndexChange={() => {}}
      onClose={() => setViewer(undefined)}
      renderers={null}
    />
  </Show>
);
const Place = () => <div ref={(place) => queueMicrotask(() => window.surfacesOfUi?.(place))} class="k2b-ui" />;

render(
  () => (
    <Workspace>
      <Pane label="Receipts">
        <Button onClick={() => setOpen(true)}>New receipt</Button>
        <Place />
        <Viewer place="outside" />
        <Dialog title="New receipt" open={open()} onOpenChange={setOpen} foot={<Button variant="primary">Save</Button>}>
          <Field label="Subject">
            <Input value="" />
          </Field>
          <Button onClick={() => setViewer("inside")}>Lightbox inside</Button>
          <Button onClick={() => setViewer("outside")}>Lightbox outside</Button>
          <Menu label="Menu of v2" items={[{ label: "Newest first", onClick: () => {} }]} />
          <Popover label="Popover of v2" content={<p>Text of v2</p>} />
          <CodeField
            label="Query"
            value={query()}
            onInput={(value) => {
              setQuery(value);
              setWords(true);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !words()) return;
              event.preventDefault();
              setWords(false);
            }}
            popup={
              words()
                ? {
                    at: 0,
                    content: <CodeField.Option id="word" active label="select" />,
                  }
                : undefined
            }
          />
          <Place />
          <Viewer place="inside" />
        </Dialog>
      </Pane>
    </Workspace>
  ),
  root,
);
