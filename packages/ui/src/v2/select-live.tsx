/**
 * The behaviour of a v2 `Select`: the listbox, its keys and typeahead, its position and core's form input, on the
 * ui-sdk core. It loads when a person first reaches for the select (`Select` in `controls.tsx` draws the same trigger
 * until then), so a page with selects carries none of it in its first bundle.
 */
import { createSignal, onMount, Show } from "solid-js";
import { type ChoiceItem, useSelect } from "./behavior/select";
import type { FieldIds, SelectProps } from "./controls";
import { Ends } from "./ends";
import { Icon } from "./marks";

/** What a person did on the trigger before this loaded: a press (a click, Enter or Space) and the keys they typed. */
export type SelectWake = { press: boolean; keys: KeyboardEventInit[] };

export const SelectLive = (props: { select: SelectProps; field?: FieldIds; wake: SelectWake }) => {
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
  // The trigger took the place of the one the page drew: it keeps the focus, and what the person did there happens
  // here, in order, so no press and no key is lost.
  onMount(() => {
    if (!trigger) return;
    trigger.focus();
    if (props.wake.press) trigger.click();
    for (const key of props.wake.keys) trigger.dispatchEvent(new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true }));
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
        aria-label={field ? undefined : props.select.label}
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
      <select.FormInput />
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
