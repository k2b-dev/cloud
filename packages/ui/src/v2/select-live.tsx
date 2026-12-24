/**
 * The behaviour of a v2 `Select`: the listbox, its keys and typeahead, its position and core's form input, on the
 * ui-sdk core. `Select` in `controls.tsx` draws the same trigger until someone opens it, so a page with selects
 * carries none of this in its first bundle.
 *
 * A long list opens with a search at its top, in the place and the measures of a `Picker`'s, and finds what a searching
 * `Select` finds. On the phone it is a sheet, as a `Picker` is, so the on-screen keyboard moves it as a whole.
 */
import { createMemo, createRenderEffect, createSignal, createUniqueId, onMount, Show } from "solid-js";
import { touchedLast } from "../internal/last-touch";
import { opensWithSearch } from "../internal/option-search";
import { useUiMessages } from "../intl/messages";
import { announce } from "./announce";
import { holdSheetOpen } from "./behavior/overlays";
import { type ChoiceItem, useSelect } from "./behavior/select";
import { useControlMessages } from "./control-messages";
import type { FieldIds, SelectProps } from "./controls";
import { Ends } from "./ends";
import { Icon } from "./marks";
import { optionMatches } from "./option-match";
import { usePhone } from "./phone";
import { ChosenFace, describedBy, hasFace, OptionBody, optionOf, SelectEntries, selectedWords, selectValues } from "./select-values";

/** Takes the place of the page's trigger when someone opened it: with its focus, if it had it, and open. */
export const SelectLive = (props: { select: SelectProps; field?: FieldIds; focus: boolean }) => {
  const field = props.field;
  let trigger: HTMLElement | undefined;
  // the behaviour layer owns the trigger's id, so the field names it through aria-labelledby; its label focuses it
  field?.named(() => trigger?.focus());
  const t = useControlMessages();
  const ui = useUiMessages();
  const phone = usePhone();
  const options = createMemo(() => props.select.options.map(optionOf));
  // looked up for every option on every key of the search, so a list of thousands stays quick
  const byValue = createMemo(() => new Map(options().map((option) => [option.value, option])));
  const items = (): ChoiceItem[] => options().map(({ value, label, disabled }) => ({ value, label, disabled }));
  // one option with an icon gives every option its place, so the words of the list stand on one edge
  const room = () => options().some((option) => hasFace(option) && !option.face);
  // Without `onChange` core holds the choice (so a form's reset puts it back); the field only follows it.
  const [chosen, setChosen] = createSignal<readonly string[]>(selectValues(props.select));
  const values = () => (props.select.onChange ? selectValues(props.select) : chosen());
  const [open, setOpen] = createSignal(false);
  // Decided when the list opens and kept until it closes, so the search neither comes nor goes while someone uses it.
  const searches = createMemo<boolean>((before) => (open() ? before : opensWithSearch(options(), props.select.search)), false);
  const common = () => ({
    items: items(),
    placeholder: props.select.placeholder,
    disabled: props.select.disabled,
    required: field?.required,
    name: props.select.name ?? field?.name,
    onOpenChange: setOpen,
    presentation: searches() && phone() ? ("sheet" as const) : ("popover" as const),
    matches: (value: string, query: string) => {
      const option = byValue().get(value);
      return option !== undefined && optionMatches(option, query);
    },
  });
  /** Several values stay in the open list: the search starts over, and what the press did is heard beside it. */
  const picked = (before: readonly string[], next: readonly string[]) => {
    const value = next.find((each) => !before.includes(each)) ?? before.find((each) => !next.includes(each));
    const label = value === undefined ? undefined : byValue().get(value)?.label;
    if (!searches() || value === undefined || label === undefined) return;
    announce(next.includes(value) ? t().valueAdded({ label }) : t().valueRemoved({ label }));
    select.startOver(value);
  };
  const select = useSelect(() => {
    const own = props.select;
    if (own.multiple)
      return {
        ...common(),
        multiple: true as const,
        ...(own.onChange ? { value: [...(own.value ?? [])] } : { defaultValue: [...(own.value ?? [])] }),
        onValueChange: (next: string[], details?: { reason: string }) => {
          const before = values();
          setChosen(next);
          own.onChange?.(next);
          if (details?.reason === "item-press") picked(before, next);
        },
      };
    return {
      ...common(),
      ...(own.onChange ? { value: own.value ?? null } : { defaultValue: own.value ?? null }),
      onValueChange: (next: string | null) => {
        // a form's reset may put back "nothing chosen"; the caller hears only of a value
        setChosen(next === null ? [] : [next]);
        if (next !== null) own.onChange?.(next);
      },
    };
  });
  // A form's reset puts the input back to its default and core's choice to the one it began with: both are the value
  // the select began with (the caller's, while the caller holds it).
  const began = props.select.multiple ? "" : (props.select.value ?? "");
  let input: HTMLInputElement | undefined;
  createRenderEffect(() => {
    const value = props.select.multiple ? "" : props.select.onChange ? (props.select.value ?? "") : began;
    if (input) input.defaultValue = value;
  });
  const words = () => selectedWords(props.select, values());
  onMount(() => {
    if (props.focus) trigger?.focus();
    select.show(touchedLast() ? "touch" : undefined);
  });
  const Row = (choice: ChoiceItem) => {
    const item = byValue().get(choice.value) ?? choice;
    const ids = { description: createUniqueId(), meta: createUniqueId() };
    return (
      <select.Item
        class="k2-mi"
        value={item.value}
        label={item.label}
        disabled={item.disabled}
        aria-label={item.label}
        aria-describedby={describedBy(item, ids)}
      >
        <OptionBody option={item} room={room()} ids={ids} />
        <Show
          when={searches()}
          fallback={
            <select.ItemIndicator item={item.value} class="k2-mi-meta">
              <Icon name="check" />
            </select.ItemIndicator>
          }
        >
          {/* its place stays without a check, so a name that wraps keeps its lines */}
          <span class="k2-mi-tick" aria-hidden="true">
            <Show when={values().includes(item.value)}>
              <Icon name="check" />
            </Show>
          </span>
        </Show>
      </select.Item>
    );
  };
  return (
    <>
      <select.Trigger
        id={props.select.id}
        ref={(element: HTMLElement) => {
          trigger = element;
        }}
        class="k2-input"
        data-k2-part="Select"
        data-variant={props.select.variant}
        data-select=""
        data-multiple={props.select.multiple ? "" : undefined}
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={props.select.disabled ? "" : undefined}
        aria-labelledby={field?.label}
        aria-label={field?.label ? undefined : props.select.label}
        aria-describedby={field?.described}
        aria-invalid={field?.invalid ? "true" : undefined}
      >
        <ChosenFace select={props.select} chosen={values()} />
        <span class="k2-input-value" data-placeholder={words() === undefined ? "" : undefined}>
          {/* the value part of core, with the chosen label in a form that keeps its start and its domain; several
              chosen labels are one line that is cut at its end */}
          <select.Value placeholder={props.select.placeholder ?? ""}>
            <Show when={words()} fallback={props.select.placeholder ?? ""}>
              {(text) => (
                <Show when={props.select.multiple} fallback={<Ends text={text()} />}>
                  {text()}
                </Show>
              )}
            </Show>
          </select.Value>
        </span>
        <Icon name="chevron-down" />
      </select.Trigger>
      {/* core's form input: sent, validated (`required`), reset with the form, and it fires `change` */}
      <select.FormInput
        ref={(element: HTMLElement) => {
          if (!(element instanceof HTMLInputElement)) return;
          input = element;
          element.defaultValue = props.select.multiple ? "" : props.select.onChange ? (props.select.value ?? "") : began;
        }}
      />
      <Show when={props.select.multiple}>
        <SelectEntries name={props.select.name ?? field?.name} values={values()} disabled={props.select.disabled} />
      </Show>
      <Show when={searches()} fallback={<select.Popup class="k2-menu" data-listbox="" sideOffset={4} collisionPadding={8} option={Row} />}>
        <select.Surface
          ref={holdSheetOpen}
          class="k2-pop k2-picker"
          data-listbox=""
          data-k2-part="Select.list"
          sideOffset={4}
          collisionPadding={8}
        >
          {/* a press beside the text belongs to the search and never takes the focus from it */}
          <label
            class="k2-picker-frame"
            onMouseDown={(event) => {
              if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
            }}
          >
            <span class="k2-picker-field">
              <select.Input placeholder={ui().searchLabel} aria-label={ui().searchLabel} />
            </span>
          </label>
          <div class="k2-picker-list">
            <select.List option={Row} />
            <select.Empty class="k2-select-note">{t().nothingFound}</select.Empty>
          </div>
        </select.Surface>
      </Show>
    </>
  );
};
