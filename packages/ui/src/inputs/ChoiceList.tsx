import { Index, type JSX, Show } from "solid-js";
import { createFieldMeta, Field, fieldDescribedBy } from "../internal/field";
import { optionDescription } from "../internal/option-description";
import { radioKeyTarget } from "../internal/radio-keys";
import type { ValueFieldProps } from "./field-contract";
import { resolveMaybeAccessor } from "./field-contract";

export type ChoiceListOption<T extends string = string> = {
  value: T;
  label: string;
  /** One sentence on what the choice means. */
  description?: string;
  /**
   * Shown in place of `description`, such as a colored `Tag`. A function, so each place gets its own element.
   * It shows only with a `description`, which stays the text that search and screen readers use.
   */
  descriptionVisual?: () => JSX.Element;
  /** A quiet tag after the label, such as "Default" for the choice that applies without one. */
  marker?: string;
  /** A Tabler icon class before the text, such as `ti ti-truck`, when a picture helps tell the choices apart. */
  icon?: string;
  /** This choice is not possible now. Say why in `description`; a disabled chosen option still shows as chosen. */
  disabled?: boolean;
};

export type ChoiceListProps<T extends string = string> = Omit<ValueFieldProps<T | null>, "onValueChange" | "onValueCommit"> & {
  options: readonly ChoiceListOption<T>[];
  /** Cards by default; `list` joins compact rows in one frame, with details below the frame. */
  variant?: "cards" | "list";
  /** The chosen value is being saved: a spinner beside its label, and the group is busy. Choosing again is still possible. */
  busy?: boolean;
  /** Busy spinner's name for screen readers, such as "Saving". */
  busyLabel?: string;
  /** Follow-up controls for the chosen option: under its card row, or below the whole frame in `list`. */
  details?: JSX.Element;
  onValueChange?: (value: T) => void;
  onValueCommit?: (value: T) => void;
};

/**
 * A labeled single choice shown as cards or compact framed rows, each with a radio and a label.
 * Cards explain consequences below the label; `list` puts short additions beside it. `details`
 * opens under the chosen card's row, or below the whole list frame. Use `ChoiceChips` for quick picks
 * without explanation, `RichSelect` for longer lists in a dropdown, and `TileButton` from v2 for a choice with a preview.
 */
export function ChoiceList<T extends string = string>(props: ChoiceListProps<T>): JSX.Element {
  const meta = createFieldMeta(props.id);
  let group: HTMLDivElement | undefined;
  const value = () => resolveMaybeAccessor(props.value) ?? null;
  const enabled = (index: number) => index >= 0 && index < props.options.length && !props.options[index]?.disabled;
  // The chosen option holds the tab stop; without one that can take focus, the first option that can.
  const tabStop = (index: number) => {
    const chosen = props.options.findIndex((option, candidate) => option.value === value() && enabled(candidate));
    return index === (chosen >= 0 ? chosen : props.options.findIndex((_, candidate) => enabled(candidate)));
  };
  // Arrows step over disabled options; Home and End go to the first and last option that can be chosen.
  const keyTarget = (key: string, index: number) => {
    const count = props.options.length;
    let target = radioKeyTarget(key, index, count);
    for (let steps = 0; target !== undefined && !enabled(target) && steps < count; steps++) {
      target = key === "Home" ? target + 1 : key === "End" ? target - 1 : radioKeyTarget(key, target, count);
    }
    return target !== undefined && enabled(target) ? target : undefined;
  };
  const choose = (index: number, focus = false) => {
    const option = props.options[index];
    if (!option || props.disabled || option.disabled) return;
    props.onValueChange?.(option.value);
    props.onValueCommit?.(option.value);
    if (focus) queueMicrotask(() => group?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus());
  };
  return (
    <Field
      meta={meta}
      labelFor={false}
      class={props.class}
      label={props.label}
      description={props.description}
      error={props.error}
      required={props.required}
      disabled={props.disabled}
    >
      <div
        class="k2b-choice-list"
        data-variant={props.variant ?? "cards"}
        ref={group}
        role="radiogroup"
        aria-label={props.label ? undefined : props["aria-label"]}
        aria-labelledby={props.label ? meta.labelId : undefined}
        aria-describedby={fieldDescribedBy(meta, props)}
        aria-disabled={props.disabled ? "true" : undefined}
        aria-busy={props.busy ? "true" : undefined}
      >
        {/* Rows stay by position, so options rebuilt with new objects keep their buttons and the focus on them. */}
        <Index each={props.options}>
          {(option, index) => {
            const checked = () => value() === option().value;
            const descriptionId = `${meta.controlId}-option-${index}`;
            return (
              <>
                <button
                  type="button"
                  role="radio"
                  class="k2b-choice-list__option"
                  aria-checked={checked()}
                  aria-describedby={option().description ? descriptionId : undefined}
                  disabled={props.disabled || option().disabled}
                  tabIndex={tabStop(index) ? 0 : -1}
                  onClick={() => choose(index)}
                  onKeyDown={(event) => {
                    const target = keyTarget(event.key, index);
                    if (target === undefined) return;
                    event.preventDefault();
                    choose(target, true);
                  }}
                >
                  <span class="k2b-choice-list__radio" aria-hidden="true" />
                  <Show when={option().icon}>{(icon) => <i class={`k2b-choice-list__icon ${icon()}`} aria-hidden="true" />}</Show>
                  <span class="k2b-choice-list__text">
                    <span class="k2b-choice-list__label">
                      {option().label}
                      <Show when={option().marker}>{(marker) => <span class="k2b-choice-list__marker">{marker()}</span>}</Show>
                      {/* The spinner's place is always there, so a save starting or ending moves nothing. */}
                      <span class="k2b-choice-list__busy">
                        <Show when={checked() && props.busy}>
                          <i class="ti ti-loader-2 k2b-spin" role="img" aria-label={props.busyLabel} />
                        </Show>
                      </span>
                    </span>
                    {optionDescription(option, "k2b-choice-list__description", descriptionId)}
                  </span>
                </button>
                <Show when={props.variant !== "list" && checked() && props.details}>
                  <div class="k2b-choice-list__details">{props.details}</div>
                </Show>
              </>
            );
          }}
        </Index>
      </div>
      <Show when={props.variant === "list" && props.options.some((option) => option.value === value()) && props.details}>
        <div class="k2b-choice-list__details">{props.details}</div>
      </Show>
    </Field>
  );
}
