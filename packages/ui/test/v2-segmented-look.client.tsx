import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { Button as V1Button } from "../src/actions/Button";
import { Dropdown } from "../src/actions/Dropdown";
import { SegmentedControl as V1 } from "../src/actions/SegmentedControl";
import { TextInput } from "../src/inputs/TextInput";
import { Bar, Button, Canvas, Input, Tools, SegmentedControl as V2 } from "../src/v2";

// The segmented control of both libraries in the same states, each in its own scope, so a test can hold one against the
// other: `[data-cell="v1-words"]` and `[data-cell="v2-words"]`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const views = [
  { value: "day", label: "Day" },
  { value: "week", label: "Work week" },
  { value: "month", label: "Month" },
];
const long = [
  { value: "mine", label: "Mine" },
  { value: "all", label: "Everything from all departments" },
];

type Kind = { options?: typeof views; compact?: boolean; disabled?: boolean; wide?: boolean };
const OneV1 = (props: Kind) => {
  const [value, setValue] = createSignal("week");
  return (
    <V1
      ariaLabel="View"
      options={props.options ?? views}
      value={value}
      onValueChange={setValue}
      size={props.compact ? "sm" : "md"}
      disabled={props.disabled}
      stretch={props.wide}
    />
  );
};
const OneV2 = (props: Kind) => {
  const [value, setValue] = createSignal("week");
  return (
    <V2
      label="View"
      options={props.options ?? views}
      value={value()}
      onChange={setValue}
      compact={props.compact}
      disabled={props.disabled}
      wide={props.wide}
    />
  );
};

const kinds: [string, Kind][] = [
  ["words", {}],
  ["compact", { compact: true }],
  ["disabled", { disabled: true }],
  ["long", { options: long }],
];
/** In a place that is exactly as high as the control and hides what stands out of it, as a Canvas in a bar does. */
const cuts: [string, Kind][] = [
  ["cut", {}],
  ["cut-compact", { compact: true }],
];
const Cell = (props: { name: string; children: JSX.Element }) => (
  <div data-cell={props.name} style={{ display: "flex", "align-items": "center", gap: "8px", "max-width": "240px" }}>
    {props.children}
  </div>
);

const root = document.getElementById("root");
if (!root) throw new Error("segmented look: #root is missing");
render(
  () => (
    <>
      <div class="k2b-ui">
        <For each={kinds}>
          {([name, kind]) => (
            <Cell name={`v1-${name}`}>
              <OneV1 {...kind} />
            </Cell>
          )}
        </For>
        <For each={cuts}>
          {([name, kind]) => (
            <Cell name={`v1-${name}`}>
              <div style={{ overflow: "hidden" }}>
                <OneV1 {...kind} />
              </div>
            </Cell>
          )}
        </For>
        <Cell name="v1-one-disabled">
          <V1
            ariaLabel="View"
            options={views.map((view) => ({ ...view, disabled: view.value === "month" }))}
            value="week"
            onValueChange={() => {}}
          />
        </Cell>
        <Cell name="v1-menu">
          <Dropdown.Root
            phone="sheet"
            label="View"
            items={[
              {
                sectionLabel: "Sort",
                layout: "row",
                items: [
                  { label: "Newest", choice: "radio", checked: true, action: () => {} },
                  { label: "Oldest", choice: "radio", checked: false, action: () => {} },
                ],
              },
              { label: "Rename", action: () => {} },
            ]}
          >
            <Dropdown.Trigger>View</Dropdown.Trigger>
          </Dropdown.Root>
        </Cell>
        <Cell name="v1-beside">
          <V1Button variant="secondary">Save</V1Button>
          <TextInput label="Name" value={() => "Alex"} />
        </Cell>
      </div>
      <div class="k2-ui">
        <For each={kinds}>
          {([name, kind]) => (
            <Cell name={`v2-${name}`}>
              <OneV2 {...kind} />
            </Cell>
          )}
        </For>
        <For each={cuts}>
          {([name, kind]) => (
            <Cell name={`v2-${name}`}>
              <div style={{ overflow: "hidden" }}>
                <OneV2 {...kind} />
              </div>
            </Cell>
          )}
        </For>
        <Cell name="v2-accent">
          <div style={{ "--k2-app": "#b45309", "--k2-app-text": "#92400e" }}>
            <Canvas label="Drawing" appAccent>
              <OneV2 compact />
            </Canvas>
          </div>
        </Cell>
        <Cell name="v2-icons">
          <V2
            label="Alignment"
            value="left"
            options={[
              { value: "left", label: "Left", icon: "align-left", iconOnly: true },
              { value: "right", label: "Right", icon: "align-right", iconOnly: true },
            ]}
          />
        </Cell>
        <Cell name="v2-tools">
          <div style={{ width: "100%", overflow: "hidden" }}>
            <Bar
              start="Projects"
              end={
                <Tools label="View">
                  <Button icon="list" label="List" variant="ghost" pressed onClick={() => {}} />
                  <Button icon="layout-grid" label="Tiles" variant="ghost" pressed={false} onClick={() => {}} />
                </Tools>
              }
            />
          </div>
        </Cell>
        <Cell name="v2-beside">
          <Button>Save</Button>
          <Input label="Name" value="Alex" />
        </Cell>
      </div>
    </>
  ),
  root,
);
window.__k2Mounted = true;
