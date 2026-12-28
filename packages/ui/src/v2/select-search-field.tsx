import { createMemo, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import type { PartProps, SlotComponent } from "./behavior/adapter";
import { Button } from "./button";
import { useControlMessages } from "./control-messages";
import type { FieldIds, SelectOption, SelectSearchProps } from "./controls";
import type { LookupItem } from "./list-query";
import { custom, Icon } from "./marks";
import { hasFace, OptionFace } from "./select-values";

// The field of a searching `Select`, as the page's shell (`select-search.tsx`) and its behaviour
// (`select-search-live.tsx`) both draw it: on the server, in the first picture and once the behaviour has loaded, so
// nothing moves when the page wakes.

/** What the field and its behaviour share: the choice, the names of its values, and the text input that stands now. */
export type SearchModel = {
  select: SelectSearchProps;
  field?: FieldIds;
  /** The chosen values, in the order they were chosen. */
  values: () => readonly string[];
  choose: (next: readonly string[]) => void;
  remove: (value: string) => void;
  clear: () => void;
  entry: (value: string) => SelectOption;
  /** `entry` has a name for this value, not only its code. */
  named: (value: string) => boolean;
  /** The name of this value is still on its way. */
  waiting: (value: string) => boolean;
  /** The words of the one chosen value; empty with none, and with several. */
  label: () => string;
  remember: (items: readonly LookupItem[]) => void;
  input: () => HTMLInputElement | undefined;
  hold: (input: HTMLInputElement) => void;
  /** What else a form's reset ends: the text a person was typing. */
  onReset: (run: () => void) => void;
};

/** What a person did in the field before its behaviour was there, which it goes on with. */
export type SearchCarry = { focused: boolean; open: boolean; text?: string; from?: number; to?: number };

/**
 * What `load` brings is searched, not listed: a magnifier leads the field, its words stay behind the chips, and no list
 * opens before the first letter. `options` the page has are a list, with the arrow of every Select, and so is what
 * `load` brings where the list opens with the focus.
 */
export const isSearched = (select: SelectSearchProps) => select.load !== undefined && !select.openOnFocus;

export type FieldParts = { Chips: SlotComponent; Chip: SlotComponent; Input: SlotComponent; Trigger: SlotComponent };

/** The field: chips before the text with `multiple`, the chosen value (or the names of `oneLine`) as the text itself otherwise. */
export const SearchField = (props: {
  model: SearchModel;
  parts: FieldParts;
  picker?: boolean;
  /** The text a person is typing, if any; it takes the place of the chosen value. */
  typed: string | undefined;
  /** More of the text input: its handlers, and its value where no behaviour holds it. */
  input?: PartProps;
  /** The text input also reads this line, such as why the list is short. */
  described?: string;
  failed?: boolean;
  busy?: boolean;
  /** Someone pressed the field, not one of its buttons. */
  onPress: () => void;
  ref?: (box: HTMLElement) => void;
}) => {
  const { model, parts } = props;
  const { select, field, values } = model;
  const t = useControlMessages();
  const chosenId = createUniqueId();
  const failure = createUniqueId();
  const one = () => (select.multiple ? undefined : values()[0]);
  const waits = () => {
    const value = one();
    return value !== undefined && props.typed === undefined && model.waiting(value);
  };
  const face = createMemo(() => {
    const value = one();
    const option = value === undefined || props.typed !== undefined || waits() ? undefined : model.entry(value);
    return option && hasFace(option) ? option : undefined;
  });
  const clearable = () => one() !== undefined && !field?.required && !select.disabled;
  const searched = isSearched(select);
  /**
   * The chosen names of a field that stays one line. They stand in the empty input, and typing takes their place. The
   * newest comes first: the line is cut at its end, and a person has to see whom they just took.
   */
  const line = () =>
    select.oneLine
      ? values()
          .toReversed()
          .map((value) => model.entry(value).label)
          .join(", ")
      : "";
  // the words of the empty field: beside chips they would only stand in the way, except where they say that the field
  // searches; a chosen name covers them
  const invites = () => {
    if (!select.multiple) return !waits();
    return props.picker || values().length === 0 || (searched && !select.disabled);
  };
  const wire = (box: HTMLElement) => {
    // a press anywhere in the field belongs to its text; a press on a button of it does its own
    const press = (event: MouseEvent) => {
      if (select.disabled || (event.target instanceof Element && event.target.closest("button"))) return;
      const input = model.input();
      input?.focus();
      // typing takes the place of the chosen name
      if (searched && one() !== undefined && props.typed === undefined) input?.select();
      props.onPress();
    };
    const keep = (event: MouseEvent) => {
      if (event.target !== model.input()) event.preventDefault();
    };
    const listen = () => {
      const target = props.picker ? (box.closest<HTMLElement>(".k2-picker-frame") ?? box) : box;
      target.addEventListener("click", press);
      target.addEventListener("mousedown", keep);
      onCleanup(() => {
        target.removeEventListener("click", press);
        target.removeEventListener("mousedown", keep);
      });
    };
    if (props.picker) onMount(listen);
    else listen();
    props.ref?.(box);
  };
  const Text = () => (
    <parts.Input
      {...props.input}
      id={select.id}
      ref={(element: HTMLElement) => {
        if (element instanceof HTMLInputElement) model.hold(element);
      }}
      placeholder={line() || (invites() ? select.placeholder : undefined)}
      aria-labelledby={field?.label}
      aria-label={field?.label ? undefined : select.label}
      aria-describedby={
        [field?.described, select.multiple && values().length ? chosenId : undefined, props.described, props.failed ? failure : undefined]
          .filter(Boolean)
          .join(" ") || undefined
      }
      aria-invalid={field?.invalid ? "true" : undefined}
      aria-required={field?.required ? "true" : undefined}
      aria-busy={props.busy ? "true" : undefined}
      disabled={select.disabled}
      autocomplete="off"
      spellcheck={false}
      // Always a value: a style that goes away takes the whole attribute with it, also the anchor that core wrote there,
      // and the open list would stand elsewhere on the page until the next frame.
      style={custom({ "--k2-typed": `${props.typed?.length ?? 0}` })}
    />
  );
  const End = () => (
    <>
      {/* Stands even with nothing in it: as the last child the text would be put in again, and lose the focus, when a
          chip or a face comes before it. */}
      <span class="k2-input-end" hidden={searched && !clearable()}>
        <Show
          when={clearable()}
          fallback={
            <Show when={!searched}>
              <parts.Trigger class="k2-select-open" aria-hidden="true" tabindex="-1" disabled={select.disabled}>
                <Icon name={props.failed ? "alert-circle" : "chevron-down"} />
              </parts.Trigger>
            </Show>
          }
        >
          <Button variant="ghost" icon="x" label={t().clearText} onClick={model.clear} />
        </Show>
      </span>
      <Show when={props.failed}>
        <span class="k2-hidden-text" id={failure}>
          {t().listFailed}
        </span>
      </Show>
    </>
  );
  const Chosen = () => (
    <Show when={select.multiple && values().length}>
      <span class="k2-hidden-text" id={chosenId}>
        {t().chosenCount({ count: values().length })} {line()}
      </span>
    </Show>
  );
  const Lead = () => (
    <Show when={!props.picker && searched && !face() && !waits()}>
      <Icon name={props.failed ? "alert-circle" : "search"} />
    </Show>
  );
  return (
    <Show
      when={select.multiple && !select.oneLine}
      fallback={
        <span
          ref={wire}
          class="k2-input"
          data-k2-part="Select"
          data-search-select=""
          data-combobox=""
          data-searched={searched ? "" : undefined}
          data-face={face() ? "" : undefined}
          data-names={line() ? "" : undefined}
          data-variant={select.variant}
          data-invalid={field?.invalid ? "" : undefined}
          data-disabled={select.disabled ? "" : undefined}
        >
          <Lead />
          <Show when={face()}>
            {(option) => (
              <span class="k2-select-face">
                <OptionFace option={option()} />
              </span>
            )}
          </Show>
          <Show when={waits()}>
            <span class="k2-select-face" aria-hidden="true">
              <span class="k2-skel" />
            </span>
          </Show>
          <Chosen />
          <Text />
          <End />
        </span>
      }
    >
      <parts.Chips
        ref={wire}
        class={props.picker ? "k2-picker-field" : "k2-input"}
        data-k2-part={props.picker ? "Picker.field" : "Select"}
        data-search-select=""
        data-tags=""
        data-searched={searched ? "" : undefined}
        data-variant={select.variant}
        data-filled={values().length ? "" : undefined}
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={select.disabled ? "" : undefined}
        aria-labelledby={field?.label}
        aria-label={field?.label ? undefined : select.label}
      >
        <Lead />
        <For each={values()}>
          {(value) => {
            const option = createMemo(() => model.entry(value));
            // a value with a colour is a tag, and stands on its colour as a tag does everywhere
            const tint = () => (option().face ? undefined : custom({ "--k2-c": option().color }));
            return (
              <parts.Chip
                class="k2-chip"
                data-face={option().face ? "" : undefined}
                data-kind={tint() ? "tag" : undefined}
                style={tint()}
                value={value}
                aria-label={option().label}
              >
                <Show when={!model.waiting(value)} fallback={<span class="k2-skel" aria-hidden="true" />}>
                  <Show when={!props.picker || !tint() || option().icon}>
                    <OptionFace option={option()} />
                  </Show>
                  <span class="k2-chip-text" title={option().label}>
                    {option().label}
                  </span>
                </Show>
                <button
                  type="button"
                  class="k2-chip-x"
                  tabindex="-1"
                  aria-label={t().removeChoice({ label: option().label })}
                  disabled={select.disabled}
                  onClick={() => {
                    model.remove(value);
                    if (props.picker) model.input()?.focus();
                  }}
                >
                  <Icon name="x" />
                </button>
              </parts.Chip>
            );
          }}
        </For>
        <Chosen />
        <Text />
        <Show
          when={!props.picker}
          fallback={
            <span class="k2-picker-measure" aria-hidden="true">
              {select.placeholder}
            </span>
          }
        >
          <End />
        </Show>
      </parts.Chips>
    </Show>
  );
};
