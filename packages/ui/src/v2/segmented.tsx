import { For, Show } from "solid-js";
import { useSegmented } from "./behavior/segmented";
import { useField } from "./controls";
import { Icon } from "./marks";
import { safeProps } from "./safe-props";

/**
 * A value of a `SegmentedControl`: its words, and a symbol before them where it helps. With `href` the value is an
 * address of its own (such as `?method=freeipa`): choosing it opens that address.
 */
export type SegmentOption = { value: string; label: string; icon?: string; href?: string };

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
  /**
   * The values fill the whole width, each as wide as its words and the rest shared in equal parts, such as the kind of
   * account above a sign-in form.
   */
  wide?: boolean;
};

/**
 * A few values side by side on one grey track, one of which is chosen: a choice of a value (a format, a unit, a size,
 * the kind of account), never a way between views, which is `Tabs`. One Tab stop on the chosen value; the arrows move
 * and choose, as in any radio group (the behaviour layer on the ui-sdk core). The chosen value is lifted on the surface
 * with a control's edge; every value keeps its weight and width, so choosing moves nothing.
 *
 * When every value has an `href`, each is a link to its own address, the chosen one marked as current: the choice
 * works without a script and stays in the address, so reload and back keep it.
 */
export const SegmentedControl = (incoming: SegmentedControlProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const disabled = () => props.disabled || field?.disabled;
  field?.group();
  if (props.options.length > 0 && props.options.every((option) => option.href !== undefined))
    return (
      <nav
        class="k2-seg"
        data-k2-part="SegmentedControl"
        data-wide={props.wide ? "" : undefined}
        aria-label={field?.label ? undefined : props.label}
        aria-labelledby={field?.label}
      >
        <For each={props.options}>
          {(option) => (
            <a
              class="k2-seg-item"
              href={disabled() ? undefined : option.href}
              role={disabled() ? "link" : undefined}
              tabindex={disabled() ? -1 : undefined}
              aria-current={option.value === props.value ? "true" : undefined}
              aria-disabled={disabled() ? "true" : undefined}
            >
              <Show when={option.icon}>{(icon) => <Icon name={icon()} />}</Show>
              {option.label}
            </a>
          )}
        </For>
      </nav>
    );
  const segmented = useSegmented(() => ({
    ...(props.onChange ? { value: props.value } : { defaultValue: props.value }),
    onValueChange: (next: string | null) => {
      if (next !== null) props.onChange?.(next);
    },
    disabled: disabled(),
    required: field?.required,
    name: props.name ?? field?.name,
  }));
  return (
    <segmented.Root
      class="k2-seg"
      data-k2-part="SegmentedControl"
      data-wide={props.wide ? "" : undefined}
      aria-label={field?.label ? undefined : props.label}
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
