/**
 * Slider and colour picker for v2, each one core primitive through the adapter: dragging, keys, a native range input
 * per thumb for screen readers on phones and the form value from core's `slider`; the preset swatches, the form value and
 * the reading of any CSS colour from core's `colorPicker`. The v2 primitives add the look and the wheel
 * (`color-panel.tsx`); no ui-sdk type crosses these exports.
 */
import { formatColor, isInGamut, parseColor, toGamut } from "@ui-sdk/core/color";
import { colorPicker } from "@ui-sdk/core/color-picker";
import { slider } from "@ui-sdk/core/slider";
import { mergeProps, onCleanup, onMount } from "solid-js";
import { type PartProps, part, type SlotComponent, slotComponent, usePrimitive } from "./adapter";

export type RangeOptions = {
  value?: number;
  defaultValue?: number;
  onValueChange?: (value: number) => void;
  /** Runs once a drag or a key press that changed the value ends: for saving. */
  onValueCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  name?: string;
  /** The id of the thumb's input, so the label of a field names it. */
  thumbInputId?: string;
  /** How the value reads, for screen readers and the value part. */
  format?: Intl.NumberFormatOptions;
  locale?: string;
};

export type RangeParts = {
  /** Apply one value as a complete gesture, with the same limits and step as a drag. */
  reset: (value: number, event: MouseEvent) => void;
  Root: SlotComponent;
  /** The area that takes pointer presses; the track and the thumb stand in it. */
  Control: SlotComponent;
  Track: SlotComponent;
  /** The filled part of the track, from the start to the thumb. */
  Indicator: SlotComponent;
  /** The one thumb, with its native range input inside; `input` are that input's element props (its description). */
  Thumb: (props: PartProps & { input?: PartProps }) => ReturnType<SlotComponent>;
  /** The value as it reads. */
  Value: SlotComponent;
  /** The hidden input a form sends. */
  Input: SlotComponent;
};

/** One value on a range: one thumb. */
export function useRange(options: () => RangeOptions): RangeParts {
  const handle = usePrimitive(slider, () => {
    const { onValueChange, onValueCommit, ...rest } = options();
    return {
      ...rest,
      onValueChange: (value: number | number[]) => onValueChange?.(Array.isArray(value) ? (value[0] ?? 0) : value),
      onValueCommit: (value: number | number[]) => onValueCommit?.(Array.isArray(value) ? (value[0] ?? 0) : value),
    };
  });
  return {
    reset(value, event) {
      const before = handle.api.getValue();
      // setValue asks the owner to change and respects a disabled fieldset. Unlike a drag it has no
      // later pointerup to commit the value the owner accepted.
      if (!handle.api.setValue(value, { reason: "reset", event })) return;
      const next = handle.api.getValue();
      if (typeof next === "number" && next !== before) options().onValueCommit?.(next);
    },
    Root: slotComponent(handle, "root", "div"),
    Control: slotComponent(handle, "control", "div"),
    Track: slotComponent(handle, "track", "div"),
    Indicator: slotComponent(handle, "indicator", "div"),
    Thumb: (props) => {
      const { input, ...thumb } = props;
      // A form's reset returns the native range input to its default after core has taken its own value back (or kept
      // the value the page holds): one task later the input shows core's value again, so the input, the number shown
      // and the value sent agree.
      let element: HTMLInputElement | undefined;
      onMount(() => {
        const form = element?.form;
        if (!form) return;
        const again = () =>
          setTimeout(() => {
            if (element?.isConnected) handle.api.internal.syncInput(element, 0);
          });
        form.addEventListener("reset", again);
        onCleanup(() => form.removeEventListener("reset", again));
      });
      // mergeProps keeps the getters of the input's props (its description follows the field)
      const inputProps: PartProps = mergeProps(input ?? {}, {
        ref: (el: HTMLElement) => {
          if (el instanceof HTMLInputElement) element = el;
          input?.ref?.(el);
        },
      });
      return part(
        handle,
        "thumb",
        () => ({ index: 0 }),
        { ...thumb, children: part(handle, "thumb-input", () => ({ index: 0 }), inputProps, "input") },
        "div",
      );
    },
    Value: slotComponent(handle, "value", "output"),
    Input: slotComponent(handle, "input", "input"),
  };
}

export type ColorOptions = {
  value: string;
  /** The colour may have an opacity; without this a chosen one loses it, and `onValueCommit` does not hear of it. */
  opacity?: boolean;
  /** A swatch or a code was chosen: `#rrggbb`, or `#rrggbbaa` with `opacity`. */
  onValueChange: (value: string) => void;
  onValueCommit: (value: string) => void;
  disabled?: boolean;
  name?: string;
};

export type ColorParts = {
  /** Takes a colour as one whole choice, as a press on a swatch does. */
  choose: (code: string) => void;
  Root: SlotComponent;
  Swatches: SlotComponent;
  /** A preset colour: pass its `value`. */
  SwatchItem: SlotComponent;
  HiddenInput: SlotComponent;
};

/** `#rrggbb` of a code that may have an opacity. */
export const opaque = (hex: string) => hex.slice(0, 7);

const asCode = (text: string) => {
  const typed = text.trim();
  if (typed.startsWith("#")) return typed.replace(/\s+/g, "");
  return /^[\da-f]{3,8}$/i.test(typed) ? `#${typed}` : typed;
};

/** Whether a colour that `colorCode` reads says its opacity, also where that is 100 %: `#rrggbbff`, `rgb(1 2 3 / 1)`. */
export const hasOpacity = (text: string) => /^(#([\da-f]{4}|[\da-f]{8})|transparent|.*\/.*|([^,]*,){3}.*)$/i.test(asCode(text));

/**
 * A colour as a person types or pastes it, written as the picker writes its value: any CSS colour, and a code also
 * without its `#` or with spaces in it. `#rrggbb`, or with `opacity` `#rrggbbaa` below 100 %; nothing for other text.
 */
export const colorCode = (text: string, opacity = false): string | undefined => {
  const color = parseColor(asCode(text));
  if (!color) return;
  const hex = formatColor(isInGamut(color, "srgb") ? color : toGamut(color, "srgb"), "hex");
  return opacity ? hex : opaque(hex);
};

/** The colour of a `ColorInput` as its swatches, its form value and a form's events have it; the wheel sets it from outside. */
export function useColor(options: () => ColorOptions): ColorParts {
  const handle = usePrimitive(colorPicker, () => {
    const { opacity, onValueChange, ...rest } = options();
    return {
      format: "hex",
      ...rest,
      onValueChange: (value: string, details: { cancel: () => void }) => {
        if (opacity || value === opaque(value)) return onValueChange(value);
        // Refused and set again without it, so neither core nor the caller ever holds transparency. Core undoes a
        // refused change after this returns, so the opaque colour follows it.
        details.cancel();
        queueMicrotask(() => handle.api.setValue(opaque(value)));
      },
    };
  });
  return {
    choose: (code) => void handle.api.internal.choose(code, { reason: "input-commit" }),
    Root: slotComponent(handle, "root", "div"),
    Swatches: slotComponent(handle, "swatches", "div"),
    SwatchItem: slotComponent(handle, "swatch-item", "button"),
    HiddenInput: slotComponent(handle, "hidden-input", "input"),
  };
}
