/**
 * Segmented control behaviour for v2: one core primitive through the adapter, a radio group of a few values in a row.
 * One Tab stop on the chosen value, arrows move and choose, the form sends, resets and requires the value. A module
 * of its own, so a page without the control loads none of it. No ui-sdk type crosses this export.
 */
import { segmentedControl } from "@ui-sdk/core/segmented-control";
import { type SlotComponent, slotComponent, usePrimitive } from "./adapter";

export type SegmentedParts = {
  /** The group (a radio group). */
  Root: SlotComponent;
  /** One value; `value` names it. */
  Item: SlotComponent;
  /** The hidden native radio of a value that a form sends, resets and checks; `value` as for `Item`. */
  Input: SlotComponent;
};

/** A few values in a row, one of which is chosen. */
export function useSegmented(
  options: () => {
    value?: string;
    defaultValue?: string;
    onValueChange?: (value: string | null) => void;
    disabled?: boolean;
    required?: boolean;
    name?: string;
  },
): SegmentedParts {
  const handle = usePrimitive(segmentedControl, options);
  return {
    Root: slotComponent(handle, "root", "div"),
    Item: slotComponent(handle, "item", "button"),
    Input: slotComponent(handle, "input", "input"),
  };
}
