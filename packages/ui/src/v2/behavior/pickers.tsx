/**
 * Slider and colour picker for v2, each one core primitive through the adapter: dragging, keys, a native range input
 * per thumb for screen readers on phones and the form value from core's `slider`; the colour area, the hue slider,
 * the text input that reads any CSS colour and preset swatches from core's `colorPicker`. The v2 primitives add the
 * look; no ui-sdk type crosses these exports.
 */
import { formatColor, parseColor } from "@ui-sdk/core/color";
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
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onValueCommit?: (value: string) => void;
  disabled?: boolean;
  name?: string;
};

export type ColorParts = {
  Root: SlotComponent;
  /** Saturation across, brightness up. */
  Area: SlotComponent;
  AreaThumb: SlotComponent;
  /** The hue: pass `channel="hue"`. */
  Slider: SlotComponent;
  SliderThumb: SlotComponent;
  /** A text input that reads any CSS colour on Enter or blur. */
  Input: SlotComponent;
  /** The colour itself. */
  Swatch: SlotComponent;
  Swatches: SlotComponent;
  /** A preset colour: pass its `value`. */
  SwatchItem: SlotComponent;
  HiddenInput: SlotComponent;
};

/** The picker has no control for transparency: `#rrggbbaa`, as core writes a colour that has some, without it. */
const opaque = (hex: string) => hex.slice(0, 7);

/** A CSS colour typed in, written as the picker writes its value (`#rrggbb`); null for text that is no colour. */
export const colorCode = (text: string) => {
  const color = parseColor(text.trim());
  return color ? opaque(formatColor(color, "hex")) : null;
};

export function useColor(options: () => ColorOptions): ColorParts {
  const handle = usePrimitive(colorPicker, () => {
    const { onValueChange, ...rest } = options();
    return {
      format: "hex",
      ...rest,
      onValueChange: (value: string, details: { cancel: () => void }) => {
        if (value === opaque(value)) return onValueChange?.(value);
        // Refused and set again without it, so neither core nor the caller ever holds transparency. Core undoes a
        // refused change after this returns, so the opaque colour follows it.
        details.cancel();
        queueMicrotask(() => handle.api.setValue(opaque(value)));
      },
    };
  });
  return {
    Root: slotComponent(handle, "root", "div"),
    Area: slotComponent(handle, "area", "div"),
    AreaThumb: slotComponent(handle, "area-thumb", "div"),
    Slider: slotComponent(handle, "slider", "div"),
    SliderThumb: slotComponent(handle, "slider-thumb", "div"),
    Input: slotComponent(handle, "input", "input"),
    Swatch: slotComponent(handle, "swatch", "span"),
    Swatches: slotComponent(handle, "swatches", "div"),
    SwatchItem: slotComponent(handle, "swatch-item", "button"),
    HiddenInput: slotComponent(handle, "hidden-input", "input"),
  };
}
