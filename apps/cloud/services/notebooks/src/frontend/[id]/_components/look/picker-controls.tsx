import { Button, IconPicker, type Tab, Tabs } from "@k2b/ui/v2";
import { onMount } from "solid-js";

/**
 * The v2 controls of the symbol and cover pickers. The pickers themselves are drawing inside the note's Canvas (the
 * mockup's `.pick` panel, NoteLookPickers.tsx); their tabs, signs and Remove are v2 parts with their own look.
 */

export const PickerTabs = (props: { items: readonly Tab[]; label: string }) => <Tabs items={props.items} label={props.label} />;

export const PickerRemove = (props: { label: string; onClick: () => void }) => (
  <Button variant="ghost" onClick={() => props.onClick()}>
    {props.label}
  </Button>
);

/** The shared icon picker for a note, which stores the bare name of a sign. Its search has the focus, as the emojis' has. */
export const SignPicker = (props: { current: string | null; recent: readonly string[]; onPick: (name: string) => void }) => {
  let root: HTMLDivElement | undefined;
  onMount(() => queueMicrotask(() => root?.querySelector("input")?.focus({ preventScroll: true })));
  return (
    <div ref={root} class="nb-signs">
      <IconPicker
        value={props.current && `ti ti-${props.current}`}
        recent={props.recent.map((name) => `ti ti-${name}`)}
        onPick={(value) => props.onPick(value.replace(/^ti ti-/, ""))}
      />
    </div>
  );
};
