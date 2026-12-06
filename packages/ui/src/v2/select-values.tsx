import { For, Show } from "solid-js";
import type { SelectProps } from "./controls";

// What a Select shows and sends, the same before its behaviour loads (controls.tsx) and after (select-live.tsx).

/** The chosen words of a select, in the order of its options, joined by commas. */
export const selectedWords = (props: SelectProps, chosen: readonly string[]): string | undefined => {
  const words = props.options.flatMap((option) => {
    const entry = typeof option === "string" ? { value: option, label: option } : option;
    return chosen.includes(entry.value) ? [entry.label] : [];
  });
  return words.length ? words.join(", ") : undefined;
};

/** The values a select holds now, as a list: none, the one, or the several. */
export const selectValues = (props: SelectProps): readonly string[] =>
  props.multiple ? (props.value ?? []) : props.value === undefined ? [] : [props.value];

/** The hidden inputs that send a multiple select's values, one entry each, under its name. */
export const SelectEntries = (props: { name?: string; values: readonly string[]; disabled?: boolean }) => (
  <Show when={props.name}>
    {(name) => <For each={props.values}>{(value) => <input type="hidden" name={name()} value={value} disabled={props.disabled} />}</For>}
  </Show>
);
