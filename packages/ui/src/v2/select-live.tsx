/**
 * The behaviour of a v2 `Select`: the listbox, its keys and typeahead, its position and core's form input, on the
 * ui-sdk core. `Select` in `controls.tsx` draws the same trigger until someone opens it, so a page with selects
 * carries none of this in its first bundle.
 */
import { createRenderEffect, createSignal, createUniqueId, onMount, Show } from "solid-js";
import { type ChoiceItem, useSelect } from "./behavior/select";
import type { FieldIds, SelectProps } from "./controls";
import { Ends } from "./ends";
import { Icon } from "./marks";
import { SelectEntries, selectedWords, selectValues } from "./select-values";

/** Takes the place of the page's trigger when someone opened it: with its focus, if it had it, and open. */
export const SelectLive = (props: { select: SelectProps; field?: FieldIds; focus: boolean }) => {
  const field = props.field;
  let trigger: HTMLElement | undefined;
  // the behaviour layer owns the trigger's id, so the field names it through aria-labelledby; its label focuses it
  field?.named(() => trigger?.focus());
  const items = (): ChoiceItem[] =>
    props.select.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option));
  // Without `onChange` core holds the choice (so a form's reset puts it back); the field only follows it.
  const [chosen, setChosen] = createSignal<readonly string[]>(selectValues(props.select));
  const values = () => (props.select.onChange ? selectValues(props.select) : chosen());
  const common = () => ({
    items: items(),
    placeholder: props.select.placeholder,
    disabled: props.select.disabled,
    required: field?.required,
    name: props.select.name ?? field?.name,
  });
  const select = useSelect(() => {
    const own = props.select;
    if (own.multiple)
      return {
        ...common(),
        multiple: true as const,
        ...(own.onChange ? { value: [...(own.value ?? [])] } : { defaultValue: [...(own.value ?? [])] }),
        onValueChange: (next: string[]) => {
          setChosen(next);
          own.onChange?.(next);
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
    trigger?.click();
  });
  return (
    <>
      <select.Trigger
        id={props.select.id}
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
      <select.Popup
        class="k2-menu"
        data-listbox=""
        sideOffset={4}
        collisionPadding={8}
        option={(item: ChoiceItem) => {
          const description = createUniqueId();
          const meta = createUniqueId();
          const words = () => (
            <span class="k2-mi-label">
              <Ends text={item.label} />
            </span>
          );
          return (
            <select.Item
              class="k2-mi"
              value={item.value}
              label={item.label}
              disabled={item.disabled}
              aria-label={item.label}
              aria-describedby={[item.description && description, item.meta && meta].filter(Boolean).join(" ") || undefined}
            >
              <Show when={item.description} fallback={words()}>
                {(text) => (
                  <span class="k2-mi-text">
                    {words()}
                    <span class="k2-mi-desc" id={description}>
                      {text()}
                    </span>
                  </span>
                )}
              </Show>
              <Show when={item.meta}>
                {(text) => (
                  <span class="k2-mi-meta" id={meta}>
                    {text()}
                  </span>
                )}
              </Show>
              <select.ItemIndicator item={item.value} class="k2-mi-meta">
                <Icon name="check" />
              </select.ItemIndicator>
            </select.Item>
          );
        }}
      />
    </>
  );
};
