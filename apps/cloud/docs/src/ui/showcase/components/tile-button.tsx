import { Avatar, Inline, TileButton } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const places = [
  { name: "Shop", icon: "building-store", text: "Ready today" },
  { name: "Warehouse", icon: "building-warehouse", text: "Ready tomorrow" },
];
const documents = [
  { name: "Receipt", icon: "receipt", text: "Attach as PDF" },
  { name: "Photos", icon: "photo", text: "Attach as images" },
];
const exports = [
  { name: "Invoice", icon: "file-invoice", text: "For the customer" },
  { name: "Delivery note", icon: "clipboard-list", text: "For the handover" },
];
const guides = [
  { name: "Grid", icon: "grid-dots" },
  { name: "Ruler", icon: "ruler-2" },
];
const faces = ["Lea Brandt", "Jonas Roth", "Mira Solberg", "Clara Vogel"];

export default showcase(TileButton<string>, {
  lead: "A large button with a symbol and a short explanation, to act or to choose.",
  start: { kind: "radio", description: true, icon: true, disabled: false },
  options: [
    {
      name: "kind",
      values: { radio: "One of several", checkbox: "Any of several", button: "Action", toggle: "On or off", picture: "Picture only" },
    },
    { name: "description", label: "Second line" },
    { name: "icon", label: "Symbol" },
    { name: "disabled", label: "Last one disabled" },
  ],
  variants: {
    "One of several": {},
    "Any of several": { kind: "checkbox" },
    Action: { kind: "button" },
    "On or off": { kind: "toggle" },
    "Picture only": { kind: "picture" },
    "Without symbol": { icon: false },
    Disabled: { disabled: true },
  },
  defaults: { description: true, icon: true },
  place: "card",
  height: 260,
  example: (p) => {
    const [place, setPlace] = createSignal("Shop");
    const [included, setIncluded] = createSignal<readonly string[]>(["Receipt"]);
    const [shown, setShown] = createSignal<readonly string[]>(["Grid"]);
    const [face, setFace] = createSignal("Lea Brandt");
    const without = (list: readonly string[], name: string) => list.filter((item) => item !== name);
    const last = (name: string) => name === "Warehouse" || name === "Photos" || name === "Delivery note" || name === "Ruler";
    return p.kind === "radio" ? (
      <div role="radiogroup" aria-label="Collect from">
        <Inline wrap>
          <For each={places}>
            {(item) => (
              <TileButton
                type="radio"
                name="place"
                value={item.name}
                checked={place() === item.name}
                onChange={setPlace}
                label={item.name}
                icon={p.icon ? item.icon : undefined}
                description={p.description ? item.text : undefined}
                disabled={p.disabled ? last(item.name) : undefined}
              />
            )}
          </For>
        </Inline>
      </div>
    ) : p.kind === "checkbox" ? (
      <Inline wrap>
        <For each={documents}>
          {(item) => (
            <TileButton
              type="checkbox"
              checked={included().includes(item.name)}
              onChange={(on) => setIncluded(on ? [...included(), item.name] : without(included(), item.name))}
              label={item.name}
              icon={p.icon ? item.icon : undefined}
              description={p.description ? item.text : undefined}
              disabled={p.disabled ? last(item.name) : undefined}
            />
          )}
        </For>
      </Inline>
    ) : p.kind === "button" ? (
      <Inline wrap>
        <For each={exports}>
          {(item) => (
            <TileButton
              onClick={() => {}}
              label={item.name}
              icon={p.icon ? item.icon : undefined}
              description={p.description ? item.text : undefined}
              disabled={p.disabled ? last(item.name) : undefined}
            />
          )}
        </For>
      </Inline>
    ) : p.kind === "toggle" ? (
      <Inline wrap>
        <For each={guides}>
          {(item) => (
            <TileButton
              pressed={shown().includes(item.name)}
              onClick={() => setShown(shown().includes(item.name) ? without(shown(), item.name) : [...shown(), item.name])}
              label={item.name}
              icon={p.icon ? item.icon : undefined}
              description={p.description ? "Show while drawing" : undefined}
              disabled={p.disabled ? last(item.name) : undefined}
            />
          )}
        </For>
      </Inline>
    ) : (
      <div
        role="radiogroup"
        aria-label="Assigned to"
        style={{ display: "grid", "grid-template-columns": "repeat(4, 56px)", gap: "8px", "justify-content": "center" }}
      >
        <For each={faces}>
          {(name) => (
            <TileButton
              type="radio"
              name="face"
              value={name}
              checked={face() === name}
              onChange={setFace}
              label={name}
              labelHidden
              visual={<Avatar name={name} lines={2} decorative />}
            />
          )}
        </For>
      </div>
    );
  },
});
