/**
 * Tooltip behaviour for v2: the delay, the shared warm-up between neighbours, hover and keyboard focus, Escape, and
 * naming or describing the trigger are core's (`tooltip`). The trigger is an element someone else renders (a button),
 * so the tip binds to it instead of wrapping it. No ui-sdk type crosses this module's exports.
 */
import { tooltip as tooltipPrimitive } from "@ui-sdk/core/tooltip";
import { popupComponent, type SlotComponent, usePrimitive } from "./adapter";
import { bindSlot } from "./bind";

export type TipParts = {
  /**
   * Makes an element on the page the tip's trigger; returns the function that lets go of it. Many triggers may share
   * one tip: each passes its `payload`, which `onPayloadChange` hands on when it opens the tip.
   */
  bindTrigger: (element: HTMLElement, payload?: string) => () => void;
  /** The tip; core keeps it in the page so it names or describes its trigger. Takes `Placement` props. */
  Popup: SlotComponent;
};

let triggers = 0;

/** The elements with a tip of their own: the page's shared one (`tip-layer.tsx`) leaves them alone. */
const own = new WeakSet<HTMLElement>();
export const hasTip = (element: HTMLElement) => own.has(element);

/**
 * `visual`: the tip only shows what its triggers already say in their own names (a day of a `Heat`), so it neither
 * names nor describes them, and a trigger that is a link keeps no button type; without it the tip names or describes its trigger, as a `Popover` tip does.
 * `shared`: visual, for the one tip of all symbols, whose triggers come and go under the pointer and stay as they are.
 */
export function useTip(
  options: () => {
    onPayloadChange?: (payload: unknown) => void;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** How long the pointer rests on a trigger before the tip opens, 600 ms by default. */
    delay?: number;
    /** Allow the pointer to cross the gap to a hoverable preview. */
    closeDelay?: number;
    /** `false`: a press on the trigger leaves the tip as it is. */
    closeOnPress?: boolean;
  } = () => ({}),
  mode?: "visual" | "shared",
): TipParts {
  const handle = usePrimitive(tooltipPrimitive, options);
  return {
    bindTrigger: (element, payload) => {
      triggers += 1;
      // The host owns its layout slot. Attaching a tooltip must not turn a button into a new slot after hydration.
      const omit = ["data-slot"];
      if (mode) omit.push("aria-describedby", "aria-labelledby", "type");
      else if (element.localName !== "button") omit.push("type");
      if (mode === "shared") omit.push("id");
      else own.add(element);
      const letGo = bindSlot(handle, "trigger", { id: `k2-tip-${triggers}`, ...(payload === undefined ? {} : { payload }) }, element, omit);
      return () => {
        if (mode !== "shared") own.delete(element);
        letGo();
      };
    },
    Popup: popupComponent(handle, "content"),
  };
}
