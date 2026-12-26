import { createSignal, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { Dropdown } from "../src/actions";
import { DatePicker, Select } from "../src/inputs";
import { openFloatingWindow } from "../src/layout/FloatingWindow";
import { Combobox, Dialog, Digest, Pane, Popover, Select as SearchSelect, Table, Workspace } from "../src/v2";
import { useDrawer } from "../src/v2/behavior/overlays";

// Something that folds, with a control in its row or in its details, in every container, for
// unfolded-escape.browser.test.ts. The container and the details each have a field for a text that has to stay.

export type Container = "page" | "dialog" | "drawer" | "popover" | "window";
export type Folds = "table" | "timeline";
export type Content = "select" | "suggestions" | "search" | "dropdown" | "date" | "clearing" | "plain" | "nothing";
export type Place = "row" | "details";
export type Scene = { container: Container; folds: Folds; content: Content; place: Place };

const trees = async () => ({ items: [{ value: "alder", label: "Alder" }] });
const contents: Record<Content, () => JSX.Element> = {
  select: () => <Select value={null} options={[{ value: "alder", label: "Alder" }]} aria-label="Own" />,
  // The lists of these two leave the focus in their field, and v2 closes them at the document.
  suggestions: () => {
    const [value, setValue] = createSignal("");
    return <Combobox label="Own" value={value()} onChange={setValue} load={trees} />;
  },
  search: () => <SearchSelect label="Own" placeholder="Any tree" load={trees} openOnFocus />,
  dropdown: () => (
    <Dropdown.Root items={[{ label: "Newest first", action: () => {} }]}>
      <Dropdown.Trigger>Own</Dropdown.Trigger>
    </Dropdown.Root>
  ),
  date: () => <DatePicker value={null} aria-label="Own" />,
  // the usual way of an application: Solid runs this at the document
  clearing: () => (
    <input
      aria-label="Own"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.value) return;
        event.preventDefault();
        event.currentTarget.value = "";
      }}
    />
  ),
  plain: () => <input aria-label="Own" />,
  nothing: () => <button type="button">Own</button>,
};

const Folding = (props: { scene: Scene }) => {
  const at = (place: Place) => <Show when={props.scene.place === place}>{contents[props.scene.content]()}</Show>;
  const details = () => (
    <div class="details">
      <input aria-label="Note in the details" />
      {at("details")}
    </div>
  );
  return (
    <div class="folding">
      <input aria-label="Subject" />
      <Show
        when={props.scene.folds === "table"}
        fallback={
          <Digest
            timeline
            activity={[{ id: "1", text: "Changed", at: "2026-01-05", time: "10:00", description: at("row"), detail: details }]}
          />
        }
      >
        <Table
          label="Receipts"
          rows={[{ id: "1", name: "Pallets" }]}
          rowKey={(row) => row.id}
          columns={[
            { title: "Name", cell: (row) => row.name },
            { title: "Own", cell: () => at("row") },
          ]}
          expand={{ content: details }}
        />
      </Show>
    </div>
  );
};

const [scene, setScene] = createSignal<Scene>();
declare global {
  interface Window {
    show: (scene?: Scene) => void;
  }
}
window.show = (next) => {
  setScene(next);
  if (next?.container === "window")
    openFloatingWindow(() => <Folding scene={next} />, { title: "The window", rect: { x: 640, y: 40, width: 640, height: 700 } });
};

const Drawer = (props: { children: JSX.Element }) => {
  const drawer = useDrawer(() => ({ open: true, side: "end", onOpenChange: (open) => !open && setScene() }));
  return (
    <drawer.Popup
      backdrop={{ class: "k2-backdrop" }}
      aria-label="The drawer"
      style={{ position: "fixed", inset: "0 0 0 auto", width: "600px", background: "white" }}
    >
      {props.children}
    </drawer.Popup>
  );
};

render(
  () => (
    <Workspace>
      <Pane label="Page">
        <Show when={scene()} keyed>
          {(shown) => {
            const folding = <Folding scene={shown} />;
            const close = (open: boolean) => !open && setScene();
            if (shown.container === "page") return folding;
            if (shown.container === "dialog")
              return (
                <Dialog title="The dialog" open onOpenChange={close} foot={<span />}>
                  {folding}
                </Dialog>
              );
            if (shown.container === "drawer") return <Drawer>{folding}</Drawer>;
            if (shown.container === "popover") return <Popover label="The popover" open onOpenChange={close} content={folding} />;
            return null;
          }}
        </Show>
      </Pane>
    </Workspace>
  ),
  document.getElementById("root")!,
);
