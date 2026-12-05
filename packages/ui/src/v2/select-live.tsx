/**
 * The behaviour of a v2 `Select`: the listbox, its keys and typeahead, its position and core's form input, on the
 * ui-sdk core. `Select` in `controls.tsx` draws the same trigger until someone opens it, so a page with selects
 * carries none of this in its first bundle.
 */
import { createRenderEffect, createSignal, onMount, Show } from "solid-js";
import { type ChoiceItem, useSelect } from "./behavior/select";
import type { FieldIds, SelectProps } from "./controls";
import { Ends } from "./ends";
import { Icon } from "./marks";

/** Takes the place of the page's trigger when someone opened it: with its focus, if it had it, and open. */
export const SelectLive = (props: { select: SelectProps; field?: FieldIds; focus: boolean }) => {
  const field = props.field;
  let trigger: HTMLElement | undefined;
  // the behaviour layer owns the trigger's id, so the field names it through aria-labelledby; its label focuses it
  field?.named(() => trigger?.focus());
  const items = (): ChoiceItem[] =>
    props.select.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option));
  // Without `onChange` core holds the choice (so a form's reset puts it back); the field only follows it.
  const [chosen, setChosen] = createSignal<string | null>(props.select.value ?? null);
  const value = () => (props.select.onChange ? (props.select.value ?? null) : chosen());
  const select = useSelect(() => ({
    items: items(),
    ...(props.select.onChange ? { value: props.select.value ?? null } : { defaultValue: props.select.value ?? null }),
    onValueChange: (next: string | null) => {
      // a form's reset may put back "nothing chosen"; the caller hears only of a value
      setChosen(next);
      if (next !== null) props.select.onChange?.(next);
    },
    placeholder: props.select.placeholder,
    disabled: props.select.disabled,
    required: field?.required,
    name: props.select.name ?? field?.name,
  }));
  // A form's reset puts the input back to its default and core's choice to the one it began with: both are the value
  // the select began with (the caller's, while the caller holds it).
  const began = props.select.value ?? "";
  let input: HTMLInputElement | undefined;
  createRenderEffect(() => {
    const value = props.select.onChange ? (props.select.value ?? "") : began;
    if (input) input.defaultValue = value;
  });
  onMount(() => {
    if (props.focus) trigger?.focus();
    trigger?.click();
  });
  return (
    <>
      <select.Trigger
        ref={(element: HTMLElement) => {
          trigger = element;
        }}
        class="k2-input"
        data-k2-part="Select"
        data-select=""
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={props.select.disabled ? "" : undefined}
        aria-labelledby={field?.label}
        aria-label={field?.label ? undefined : props.select.label}
        aria-describedby={field?.described}
        aria-invalid={field?.invalid ? "true" : undefined}
      >
        <span class="k2-input-value" data-placeholder={value() === null ? "" : undefined}>
          {/* the value part of core, with the chosen label in a form that keeps its start and its domain */}
          <select.Value placeholder={props.select.placeholder ?? ""}>
            <Show when={items().find((item) => item.value === value())} fallback={props.select.placeholder ?? ""}>
              {(item) => <Ends text={item().label} />}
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
          element.defaultValue = props.select.onChange ? (props.select.value ?? "") : began;
        }}
      />
      <select.Popup
        class="k2-menu"
        data-listbox=""
        sideOffset={4}
        collisionPadding={8}
        option={(item: ChoiceItem) => (
          <select.Item class="k2-mi" value={item.value} label={item.label} disabled={item.disabled}>
            <span class="k2-mi-label">
              <Ends text={item.label} />
            </span>
            <select.ItemIndicator item={item.value} class="k2-mi-meta">
              <Icon name="check" />
            </select.ItemIndicator>
          </select.Item>
        )}
      />
    </>
  );
};
