import { createSignal, onMount } from "solid-js";
import { render } from "solid-js/web";
import { ContextMenu, Dropdown, SelectionToolbar } from "../src/actions";
import Chart from "../src/content/Chart";
import { HoverCard } from "../src/feedback/HoverCard";
import { MovedHint } from "../src/feedback/MovedHint";
import { Tooltip } from "../src/feedback/Tooltip";
import { toast } from "../src/feedback/toast";
import { DatePicker } from "../src/inputs/DatePicker";
import { Select } from "../src/inputs/Select";
import { AnchoredPopover } from "../src/layout/AnchoredPopover";
import { openFloatingWindow } from "../src/layout/FloatingWindow";
import type {} from "./surfaces-above-dialog.client";

// The surfaces of @k2b/ui for the page of surfaces-above-dialog.client.tsx, in a script that shares no module with it.

const Sort = (props: { label: string }) => (
  <Dropdown.Root items={[{ label: "Oldest first", action: () => {} }]}>
    <Dropdown.Trigger label={props.label}>{props.label}</Dropdown.Trigger>
  </Dropdown.Root>
);
let windows = 0;
const openWindow = () => {
  const title = `Notes ${++windows}`;
  openFloatingWindow(
    () => (
      <>
        <p>Text of {title}</p>
        <Sort label={`Sort ${title}`} />
        {/* An editor that takes the focus as the window opens. */}
        <input ref={(input) => onMount(() => input.focus())} aria-label={`Line of ${title}`} />
        <div class="lines" style={{ height: "60px", overflow: "auto" }}>
          <div style={{ height: "600px" }} />
        </div>
      </>
    ),
    // The second stands beside the first, over its right half.
    { title, rect: { x: windows * 200, y: 80, width: 420, height: 330 } },
  );
};

const Surfaces = () => {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [moved, setMoved] = createSignal(false);
  const [selection, setSelection] = createSignal<DOMRect>();
  let movedButton: HTMLButtonElement | undefined;
  return (
    <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px" }}>
      <button type="button" onClick={() => toast("Saved for later", { duration: 0 })}>
        Toast
      </button>
      <button type="button" onClick={openWindow}>
        Window
      </button>
      <ContextMenu items={[{ label: "Oldest first", action: () => {} }]}>
        <span>Row</span>
      </ContextMenu>
      <Sort label="Sort" />
      <button type="button" onClick={(event) => setAnchor(event.currentTarget)}>
        Panel
      </button>
      <AnchoredPopover anchor={anchor()} onClose={() => setAnchor()} label="Panel">
        <p style={{ padding: "20px" }}>Text of the panel</p>
      </AnchoredPopover>
      <DatePicker value={null} onValueChange={() => {}} aria-label="Due" />
      <Select value={null} options={[{ value: "a", label: "Alder" }]} onValueChange={() => {}} aria-label="Tree" />
      <HoverCard.Trigger content={<p>Text of the card</p>} title="Card">
        Card
      </HoverCard.Trigger>
      <Tooltip.Trigger content="Text of the tip" delay={0}>
        Tip
      </Tooltip.Trigger>
      <button type="button" ref={movedButton} onClick={() => setMoved(true)}>
        Moved
      </button>
      <MovedHint open={moved()} onDismiss={() => setMoved(false)} target={() => movedButton} action={{ label: "Go", onClick: () => {} }}>
        It stands here now
      </MovedHint>
      <button type="button" onClick={(event) => setSelection(event.currentTarget.getBoundingClientRect())}>
        Select text
      </button>
      <SelectionToolbar anchor={selection} label="Selection" onEscape={() => setSelection()}>
        <button type="button">Bold</button>
      </SelectionToolbar>
      <div style={{ width: "320px" }}>
        <Chart
          kind="bar"
          aria-label="Trees"
          data={[
            { label: "Alder", value: 3 },
            { label: "Birch", value: 5 },
          ]}
        />
      </div>
    </div>
  );
};

window.surfacesOfUi = (place) => {
  if (!place.childElementCount) render(() => <Surfaces />, place);
};
