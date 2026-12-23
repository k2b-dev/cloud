import { createMemo, createUniqueId, For, onCleanup, Show } from "solid-js";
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

export type FieldParts = { Chips: SlotComponent; Chip: SlotComponent; Input: SlotComponent; Trigger: SlotComponent };

/** The field: chips before the text with `multiple`, the chosen value as the text itself otherwise. */
export const SearchField = (props: {
  model: SearchModel;
  parts: FieldParts;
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
  const wire = (box: HTMLElement) => {
    // a press anywhere in the field belongs to its text; a press on a button of it does its own
    const press = (event: MouseEvent) => {
      if (select.disabled || (event.target instanceof Element && event.target.closest("button"))) return;
      model.input()?.focus();
      props.onPress();
    };
    const keep = (event: MouseEvent) => {
      if (event.target !== model.input()) event.preventDefault();
    };
    box.addEventListener("click", press);
    box.addEventListener("mousedown", keep);
    onCleanup(() => {
      box.removeEventListener("click", press);
      box.removeEventListener("mousedown", keep);
    });
    props.ref?.(box);
  };
  const Text = () => (
    <parts.Input
      {...props.input}
      id={select.id}
      ref={(element: HTMLElement) => {
        if (element instanceof HTMLInputElement) model.hold(element);
      }}
      // beside chips the words would only stand in the way; a chosen name covers them
      placeholder={(select.multiple ? values().length : waits()) ? undefined : select.placeholder}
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
      style={custom({ "--k2-typed": props.typed ? `${props.typed.length}` : undefined })}
    />
  );
  const End = () => (
    <span class="k2-input-end">
      <Show
        when={clearable()}
        fallback={
          <parts.Trigger class="k2-select-open" aria-hidden="true" tabindex="-1" disabled={select.disabled}>
            <Icon name={props.failed ? "alert-circle" : "chevron-down"} />
          </parts.Trigger>
        }
      >
        <Button variant="ghost" icon="x" label={t().clearText} onClick={model.clear} />
      </Show>
      <Show when={props.failed}>
        <span class="k2-hidden-text" id={failure}>
          {t().listFailed}
        </span>
      </Show>
    </span>
  );
  return (
    <Show
      when={select.multiple}
      fallback={
        <span
          ref={wire}
          class="k2-input"
          data-k2-part="Select"
          data-search-select=""
          data-combobox=""
          data-face={face() ? "" : undefined}
          data-variant={select.variant}
          data-invalid={field?.invalid ? "" : undefined}
          data-disabled={select.disabled ? "" : undefined}
        >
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
          <Text />
          <End />
        </span>
      }
    >
      <parts.Chips
        ref={wire}
        class="k2-input"
        data-k2-part="Select"
        data-search-select=""
        data-tags=""
        data-variant={select.variant}
        data-filled={values().length ? "" : undefined}
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={select.disabled ? "" : undefined}
        aria-labelledby={field?.label}
        aria-label={field?.label ? undefined : select.label}
      >
        <For each={values()}>
          {(value) => {
            const option = createMemo(() => model.entry(value));
            return (
              <parts.Chip class="k2-chip" data-face={option().face ? "" : undefined} value={value} aria-label={option().label}>
                <Show when={!model.waiting(value)} fallback={<span class="k2-skel" aria-hidden="true" />}>
                  <OptionFace option={option()} />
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
                  onClick={() => model.remove(value)}
                >
                  <Icon name="x" />
                </button>
              </parts.Chip>
            );
          }}
        </For>
        <Text />
        <End />
        <Show when={values().length}>
          <span class="k2-hidden-text" id={chosenId}>
            {t().chosenCount({ count: values().length })}
          </span>
        </Show>
      </parts.Chips>
    </Show>
  );
};
