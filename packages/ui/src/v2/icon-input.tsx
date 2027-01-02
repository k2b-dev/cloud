import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createRenderEffect, createSignal, createUniqueId, onCleanup, onMount, Show } from "solid-js";
import { useIconLocale, useIconMessages } from "../inputs/icon-messages";
import { useUiMessages } from "../intl/messages";
import { replaced } from "./behavior/presses";
import { Button } from "./button";
import { FieldContext, useField } from "./controls";
import { Icon } from "./icon";
import { type IconChoice, IconPickerBody, iconName, iconOf } from "./icon-picker";
import { labelWords, usePickerPanel } from "./picker-panel";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

export type IconInputProps = {
  /** The chosen class, such as "ti ti-book", or the exact value of a custom option. */
  value?: string | null;
  /** Called with the chosen value or null on clearing. Without this callback the field keeps the choice itself. */
  onChange?: (value: string | null) => void;
  /** An accessible name when the picker stands without a Field or Setting. */
  label?: string;
  /** The form entry, by default the name of the Field or Setting. */
  name?: string;
  /** Keep the value visible, prevent changes and omit it from the form. */
  disabled?: boolean;
  /** Offer to clear the selection. Defaults to true. */
  clearable?: boolean;
  /** Words to show while nothing is chosen. */
  placeholder?: string;
  /** The classes this person chose last, the newest first. One line of them stands above the suggestions; the application stores them. */
  recent?: readonly string[];
  /** An ungrouped list in place of the catalogue. Give the Tabler name or class in icon, or use the value itself. */
  options?: readonly { value: string; label: string; icon?: string; keywords?: readonly string[] }[];
};

/** A single Tabler icon chosen in an `IconPicker`, in a popover or a sheet on the phone. */
export const IconInput = (incoming: IconInputProps) => {
  const props = safeProps(incoming);
  const field = useField();
  const iconLocale = useIconLocale();
  const t = useIconMessages();
  const words = useUiMessages();
  const initial = props.value ?? null;
  const [own, setOwn] = createSignal(initial);
  const value = () => (props.onChange ? props.value : own()) || "";
  // The form and the caller always get the original value, whatever form it has.
  const selected = createMemo((): IconChoice | undefined =>
    props.options ? props.options.find((item) => item.value === value()) : value() ? iconOf(value(), iconLocale()) : undefined,
  );
  const label = () => selected()?.label ?? (value() || (props.placeholder ?? t().pickIcon));
  const symbol = () => iconName(selected()?.icon ?? (value() || "icons"));
  const valueId = createUniqueId();
  let trigger: HTMLElement | undefined;
  let input: HTMLInputElement | undefined;
  field?.named(() => trigger?.focus());
  const picker = usePickerPanel({
    name: () => labelWords(field?.label) || props.label || t().pickIcon,
    sheet: true,
    class: "k2-icons",
    content: () => (
      <FieldContext.Provider value={undefined}>
        <Picker />
      </FieldContext.Provider>
    ),
  });
  createEffect(() => {
    if (props.disabled) picker.close();
  });
  const choose = (next: string | null) => {
    if (props.disabled || trigger?.matches(":disabled")) return;
    const before = value();
    picker.close();
    setOwn(next);
    props.onChange?.(next);
    // Let the form see only a choice the caller actually kept, as it does with Select.
    queueMicrotask(() => {
      if (!input?.isConnected || input.value === before) return;
      input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  onMount(() => {
    const form = input?.form;
    const reset = (event: Event) => {
      if (!event.defaultPrevented) setOwn(initial);
    };
    form?.addEventListener("reset", reset);
    onCleanup(() => form?.removeEventListener("reset", reset));
  });

  // An explicit filter survives a search and reopening. The initial recommendation is only a starting view.
  const filter = createSignal<string>();
  const Picker = () => (
    <>
      <Show when={!picker.step()}>
        <picker.Title class="k2-pop-title k2-hidden-text">{t().pickIcon}</picker.Title>
      </Show>
      <IconPickerBody
        value={value()}
        onPick={choose}
        recent={props.recent}
        options={props.options}
        filter={filter}
        fit={picker.step()}
        end={() => (
          // in a panel the way back closes it
          <Show when={!picker.step()}>
            <picker.Close
              class="k2-btn"
              data-variant="ghost"
              data-icon-only=""
              aria-label={words().close}
              data-k2-tip={tipText()}
              onClick={replaced}
            >
              <Icon name="x" />
            </picker.Close>
          </Show>
        )}
        bottom={() => (
          <Show when={value()}>
            <div class="k2-icons-choice">
              <Icon name={symbol()} />
              <span class="k2-input-value">{label()}</span>
              <Show when={props.clearable !== false}>
                <Button
                  variant="ghost"
                  onClick={() => {
                    replaced();
                    choose(null);
                  }}
                >
                  {words().clearSelection}
                </Button>
              </Show>
            </div>
          </Show>
        )}
      />
    </>
  );
  return (
    <>
      <picker.Trigger
        ref={(element) => {
          trigger = element;
        }}
        class="k2-input"
        data-k2-part="IconInput"
        data-select=""
        data-disabled={props.disabled ? "" : undefined}
        data-invalid={field?.invalid ? "" : undefined}
        disabled={props.disabled}
        aria-labelledby={field?.label ? `${field.label} ${valueId}` : undefined}
        aria-label={field?.label ? undefined : [props.label ?? (value() && t().pickIcon), label()].filter(Boolean).join(" ")}
        aria-describedby={[field?.required && `${valueId}-required`, field?.described].filter(Boolean).join(" ") || undefined}
        aria-invalid={field?.invalid ? "true" : undefined}
        onKeyDown={(event: KeyboardEvent) => {
          if (isComposingKey(event) || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          trigger?.click();
        }}
      >
        <Icon name={symbol()} />
        <span class="k2-input-value" id={valueId} data-placeholder={value() ? undefined : ""}>
          {label()}
        </span>
        <Icon name="chevron-down" />
      </picker.Trigger>
      <Show when={field?.required}>
        <span class="k2-hidden-text" id={`${valueId}-required`}>
          {words().required}
        </span>
      </Show>
      <input
        ref={(element) => {
          input = element;
          // A native reset must keep the caller's current value, or restore our initial choice.
          createRenderEffect(() => {
            element.defaultValue = props.onChange ? value() : (initial ?? "");
          });
        }}
        type={field?.required ? "text" : "hidden"}
        class="k2-hidden-text"
        tabIndex={-1}
        aria-hidden="true"
        autocomplete="off"
        name={props.name ?? field?.name}
        required={field?.required}
        disabled={props.disabled}
        value={value()}
        onFocus={() => trigger?.focus()}
      />
      <picker.Panel />
    </>
  );
};
