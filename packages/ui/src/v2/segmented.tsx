import { For, Show } from "solid-js";
import { useSegmented } from "./behavior/segmented";
import { useField } from "./controls";
import { Icon } from "./marks";

/** A value of a `SegmentedControl`: its words, and a symbol before them where it helps. */
export type SegmentOption = { value: string; label: string; icon?: string };

export type SegmentedControlProps = {
  /** The two to five values, all visible, such as the formats of an image ("JPEG", "PNG", "WebP"). */
  options: readonly SegmentOption[];
  /** The chosen value. With `onChange` the caller holds it; without, the control keeps it. */
  value?: string;
  /** Called with the value a person chose. */
  onChange?: (value: string) => void;
  /** The name the value is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the control stands without a Field. */
  label?: string;
  /** The value cannot be changed now: every value dimmed, the chosen one still shown. */
  disabled?: boolean;
};

/**
 * A few values side by side in one frame, one of which is chosen: a choice of a value (a format, a unit, a size),
 * never a way between views, which is `Tabs`. One Tab stop on the chosen value; the arrows move and choose, as in any
 * radio group (the behaviour layer on the ui-sdk core). The chosen value takes a quiet fill; every value keeps its
 * weight and width, so choosing moves nothing.
 */
export const SegmentedControl = (props: SegmentedControlProps) => {
  const field = useField();
  field?.group();
  const segmented = useSegmented(() => ({
    ...(props.onChange ? { value: props.value } : { defaultValue: props.value }),
    onValueChange: (next: string | null) => {
      if (next !== null) props.onChange?.(next);
    },
    disabled: props.disabled,
    required: field?.required,
    name: props.name ?? field?.name,
  }));
  return (
    <segmented.Root
      class="k2-seg"
      data-k2-part="SegmentedControl"
      aria-label={field ? undefined : props.label}
      aria-labelledby={field?.label}
      aria-describedby={field?.described}
    >
      <For each={props.options}>
        {(option) => (
          <>
            <segmented.Item class="k2-seg-item" value={option.value}>
              <Show when={option.icon}>{(icon) => <Icon name={icon()} />}</Show>
              {option.label}
            </segmented.Item>
            <segmented.Input value={option.value} />
          </>
        )}
      </For>
    </segmented.Root>
  );
};
