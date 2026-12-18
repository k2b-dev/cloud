import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { ActionBar, Button, Canvas, Field, Input, List, Pane, Row, Section, SelectionBar, UnsavedBar, Workspace } from "../src/v2";

// A long list in a column with one floating bar at its bottom (src/v2/bar-room.browser.test.ts): what is chosen, unsaved
// changes, the actions on one thing, or an app's own floating toolbar (`k2-floatbar`), in a pane, in a pane beside its
// context column, and after a ported screen's canvas. Scrolled to the end, the last row stands above the bar.

export type BarRoomScene = {
  bar: "selection" | "unsaved" | "action" | "float";
  place: "pane" | "split" | "canvas" | "nested";
  trailing?: boolean;
};

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __barRoom: BarRoomScene;
    /** Shows or hides the bar, as a change or a choice brings it and takes it away. */
    __barShown: (shown: boolean) => void;
  }
}

const scene = window.__barRoom;
const [shown, setShown] = createSignal(true);
window.__barShown = setShown;
const rows = Array.from({ length: 40 }, (_, index) => `Eintrag ${index + 1}`);
const list = () => (
  <List label="Einträge">
    <For each={rows}>{(name) => <Row lines={[name, "Zeile zwei"]} />}</For>
  </List>
);
const bar = (): JSX.Element => {
  switch (scene.bar) {
    case "selection":
      return (
        <SelectionBar count={3} actions={[{ label: "Drucken", icon: "printer", primary: true, onClick: () => {} }]} onClear={() => {}} />
      );
    case "unsaved":
      return <UnsavedBar changes={{ count: () => 1, discard: () => {}, save: async () => {} }} />;
    case "action":
      return <ActionBar label="Aktionen" actions={[{ label: "Öffnen", icon: "external-link", primary: true, onClick: () => {} }]} />;
    case "float":
      // an app's own floating toolbar, last in its pane: the app draws its controls, the pane places it
      return (
        <div
          class="k2-floatbar"
          role="toolbar"
          aria-label="Werkzeuge"
          style={{
            display: "inline-flex",
            "align-items": "center",
            height: "44px",
            padding: "0 6px",
            "box-sizing": "border-box",
            "border-radius": "calc(var(--k2-r-control) + 6px)",
          }}
        >
          <Button icon="bold" label="Fett" />
          <Button icon="italic" label="Kursiv" />
        </div>
      );
  }
};
const main = () =>
  scene.place === "canvas" ? (
    <Pane label="Einstellungen">
      <Canvas label="Einstellungen">{list()}</Canvas>
      <Show when={shown()}>{bar()}</Show>
    </Pane>
  ) : (
    <Pane label="Einträge">
      {list()}
      <Show when={shown()}>{bar()}</Show>
    </Pane>
  );

const root = document.getElementById("root");
if (!root) throw new Error("bar-room: #root is missing");
render(
  () => (
    <Workspace>
      {scene.place === "nested" ? (
        <Pane label="Einstellungen">
          <Pane.Split>
            <Pane label="Einträge">{list()}</Pane>
            <Pane label="Angaben" width={{ fixed: 380 }}>
              <Row lines={["Angabe"]} />
            </Pane>
          </Pane.Split>
          <Show when={scene.trailing}>
            <Section title="Weitere Angaben">
              <Field label="Letzte Angabe">
                <Input />
              </Field>
            </Section>
          </Show>
          <Show when={shown()}>{bar()}</Show>
        </Pane>
      ) : scene.place === "split" ? (
        <Pane.Split>
          {main()}
          <Pane side label="Angaben">
            <List label="Angaben">
              <Row lines={["Angabe"]} />
            </List>
          </Pane>
        </Pane.Split>
      ) : (
        main()
      )}
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
