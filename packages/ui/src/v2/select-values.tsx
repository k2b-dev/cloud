import { For, type JSX, Show } from "solid-js";
import type { SelectOption, SelectProps } from "./controls";
import { Ends } from "./ends";
import type { LookupItem } from "./list-query";
import type { MarkProps } from "./marks";
import { Avatar, custom, Icon, Mark } from "./marks";
import type { Person } from "./types";

// What a Select shows and sends, the same before its behaviour loads (controls.tsx, select-search.tsx) and after
// (select-live.tsx, select-search-live.tsx).

/** An option as a value with its words. */
export const optionOf = (option: string | SelectOption): SelectOption =>
  typeof option === "string" ? { value: option, label: option } : option;

/** A loaded match as an option; what cannot be chosen says why in place of its supporting words. */
export const choiceOf = (item: LookupItem): SelectOption => ({
  value: item.value,
  label: item.label,
  face: item.face,
  meta: item.unavailable ?? item.meta,
  disabled: item.unavailable !== undefined,
});

/** The chosen words of a select, in the order of its options, joined by commas. */
export const selectedWords = (props: SelectProps, chosen: readonly string[]): string | undefined => {
  const words = props.options.flatMap((option) => {
    const entry = optionOf(option);
    return chosen.includes(entry.value) ? [entry.label] : [];
  });
  return words.length ? words.join(", ") : undefined;
};

/** The values a select holds now, as a list: none, the one, or the several. */
export const selectValues = (props: SelectProps): readonly string[] =>
  props.multiple ? (props.value ?? []) : props.value === undefined ? [] : [props.value];

type Faced = Pick<SelectOption, "face" | "icon" | "color">;

/** Whether an option leads with a face, an icon or the dot of its colour. */
export const hasFace = (option: Faced) => option.face !== undefined || option.icon !== undefined || option.color !== undefined;

/**
 * What leads an option's words: a person's avatar, a thing's mark, its icon, or the dot of its colour. With `room` an
 * option without any of them keeps the place of an icon, so the words of a list stand on one edge.
 */
export const OptionFace = (props: { option: Faced; room?: boolean }) => {
  const tint = () => custom({ "--k2-c": props.option.color });
  return (
    <Show
      when={props.option.face}
      fallback={
        <Show when={props.room || hasFace(props.option)}>
          <span class="k2-mi-lead" data-color={props.option.icon && tint() ? "" : undefined} style={tint()}>
            <Show
              when={props.option.icon}
              fallback={
                <Show when={props.option.color}>
                  <span class="k2-mi-dot" aria-hidden="true" style={tint()} />
                </Show>
              }
            >
              {(name) => <Icon name={name()} />}
            </Show>
          </span>
        </Show>
      }
    >
      {(face) =>
        "avatar" in face() ? (
          <Avatar {...(face() as { avatar: Person }).avatar} decorative />
        ) : (
          <Mark {...(face() as { mark: MarkProps }).mark} />
        )
      }
    </Show>
  );
};

/**
 * What a row of the list says of its option: its face, its words with their quiet line, and its supporting words. The
 * row names itself after the words and refers to the others by `described`, so both are heard in their own place.
 */
export const OptionBody = (props: { option: SelectOption; room: boolean; ids: OptionIds }) => {
  const words = () => (
    <span class="k2-mi-label">
      <Ends text={props.option.label} />
    </span>
  );
  return (
    <>
      <OptionFace option={props.option} room={props.room} />
      <Show when={props.option.description} fallback={words()}>
        {(text) => (
          <span class="k2-mi-text">
            {words()}
            <span class="k2-mi-desc" id={props.ids.description}>
              {text()}
            </span>
          </span>
        )}
      </Show>
      <Show when={props.option.meta}>
        {(text) => (
          <span class="k2-mi-meta" id={props.ids.meta}>
            {text()}
          </span>
        )}
      </Show>
    </>
  );
};

/** The ids of an option's quiet words. */
export type OptionIds = { description: string; meta: string };
export const describedBy = (option: SelectOption, ids: OptionIds) =>
  [option.description && ids.description, option.meta && ids.meta].filter(Boolean).join(" ") || undefined;

/** The face of the one chosen option, before its words in the closed field. */
export const ChosenFace = (props: { select: SelectProps; chosen: readonly string[] }) => {
  const option = () =>
    props.select.multiple ? undefined : props.select.options.map(optionOf).find(({ value }) => props.chosen.includes(value));
  return <Show when={option()}>{(chosen) => <OptionFace option={chosen()} />}</Show>;
};

/** The input a form validates: out of sight, but in the field's place, where the browser points at a missing value. */
export const formInputStyle: JSX.CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  margin: "-1px",
  padding: "0",
  border: "0",
  overflow: "hidden",
  "clip-path": "inset(50%)",
  "white-space": "nowrap",
  opacity: "0",
  "pointer-events": "none",
};

/** Loads what a page can wait for once the browser has nothing else to do. */
export const whenIdle = (run: () => void) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(run);
  else setTimeout(run, 200);
};

/** The hidden inputs that send a multiple select's values, one entry each, under its name. */
export const SelectEntries = (props: { name?: string; values: readonly string[]; disabled?: boolean }) => (
  <Show when={props.name}>
    {(name) => <For each={props.values}>{(value) => <input type="hidden" name={name()} value={value} disabled={props.disabled} />}</For>}
  </Show>
);
