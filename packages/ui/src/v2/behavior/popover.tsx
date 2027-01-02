import { popover as popoverPrimitive } from "@ui-sdk/core/popover";
import { createSignal } from "solid-js";
import { belowModal } from "../../internal/open-layers";
import { partId, popupComponent, type SlotComponent, slotComponent, usePrimitive } from "./adapter";
import { bindSlot } from "./bind";
import { holdSheetBottom, holdSheetOpen, type OverlayOptions } from "./overlays";

export type PopoverParts = {
  Trigger: SlotComponent;
  /**
   * Makes an element someone else rendered the popover's trigger (a menu's entry): core writes its attributes
   * (`aria-haspopup`, `aria-expanded`, `aria-controls`) and its listeners onto it, the popover opens beside it and
   * belongs to the layer it stands in. `disabled` keeps it shut. Returns the function that lets go of it.
   */
  bindTrigger: (element: HTMLElement, props?: { disabled?: boolean }) => () => void;
  /** The popover; renders only while open. Takes `Placement` props. */
  Popup: SlotComponent;
  Title: SlotComponent;
  Close: SlotComponent;
};

/**
 * Where a popover stands while a step in it holds it (`steps.ts`), in place of what its caller asked for: at the line of its
 * fixed edge, read on every frame, and on its own side of that line. The line keeps to the window by itself: with no room
 * left to keep, core has no reason to change the side.
 */
export type Stand = {
  anchor: { getBoundingClientRect: () => DOMRect };
  side: "top" | "bottom";
  sideOffset: 0;
  collisionPadding: 0;
};
/** The popovers on the page: `hold` lets one stand at a place instead of its trigger; `anchor` is the one its caller gave. */
export const standing: WeakMap<Element, { hold: (at: Stand | undefined) => void; anchor: () => unknown }> = /* @__PURE__ */ new WeakMap();

/**
 * A non-modal popover next to its trigger; Escape and an outside press close it. `presentation: "sheet"` slides it up
 * from the bottom of the screen instead, modal, and a swipe down closes it too.
 *
 * Core also closes it when the focus moves out of it. The focus that a dialog above it takes is no such move: the popover
 * stays, with what was typed into it, and has the focus back when the dialog closes (#6704).
 */
export function usePopover(
  options: () => OverlayOptions & {
    /** Keeps the focus inside, as a dialog does; the page around it stays as it is. */
    modal?: boolean;
    /** `sheet`: from the bottom of the screen; `popover` by default. */
    presentation?: "popover" | "sheet";
  } = () => ({}),
): PopoverParts {
  let surface: HTMLElement | undefined;
  /**
   * Of the element someone else rendered: one that takes the place of another while the popover is open is still the
   * trigger that opened it. It says so, and has the focus back.
   */
  let boundId: string | undefined;
  const handle = usePrimitive(popoverPrimitive, () => {
    const given = options();
    return {
      ...given,
      onOpenChange: (open: boolean, details: { reason: string; cancel: () => void }) => {
        if (!open && details.reason === "focus-out" && surface && belowModal(surface)) return details.cancel();
        given.onOpenChange?.(open);
      },
    };
  });
  const Content = popupComponent(handle, "content");
  return {
    Trigger: slotComponent(handle, "trigger", "button"),
    bindTrigger: (element, props = {}) => {
      boundId ??= partId();
      return bindSlot(handle, "trigger", { id: boundId, disabled: !!props.disabled }, element);
    },
    // as a sheet on the phone it holds its bottom when its content changes height, as a dialog's sheet does
    Popup: (props) => {
      const [at, hold] = createSignal<Stand>();
      // a function: a condition in the markup would make a memo each time core reads it in a handler
      const placed = () => at() ?? props;
      return (
        <Content
          {...props}
          anchor={placed().anchor}
          side={placed().side}
          sideOffset={placed().sideOffset}
          collisionPadding={placed().collisionPadding}
          ref={(element: HTMLElement) => {
            surface = element;
            standing.set(element, { hold, anchor: () => props.anchor });
            holdSheetBottom(element);
            holdSheetOpen(element);
            props.ref?.(element);
          }}
        />
      );
    },
    Title: slotComponent(handle, "title", "h2"),
    Close: slotComponent(handle, "close", "button"),
  };
}
