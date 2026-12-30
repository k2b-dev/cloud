/**
 * Dialog, Menu and Popover behaviour for v2. Focus trap, Escape, focus return, outside press, positioning, roving
 * focus and typeahead are core's. Each `use…` hook makes one instance and returns its parts as components; the v2
 * primitives add structure and look. No ui-sdk type crosses this module's exports.
 */
import { isFocusFromKeyboard } from "@ui-sdk/core";
import { alertDialog as alertDialogPrimitive, createConfirm } from "@ui-sdk/core/alert-dialog";
import { dialog as dialogPrimitive } from "@ui-sdk/core/dialog";
import { drawer as drawerPrimitive } from "@ui-sdk/core/drawer";
import { menu as menuPrimitive } from "@ui-sdk/core/menu";
import { popover as popoverPrimitive } from "@ui-sdk/core/popover";
import { createSignal, type JSX, onCleanup } from "solid-js";
import { belowModal } from "../../internal/open-layers";
import { type PartProps, partId, popupComponent, type SlotComponent, slotComponent, usePrimitive } from "./adapter";
import { bindSlot } from "./bind";
import { useCoreBehaviorMessages } from "./core-messages";

export type OverlayOptions = {
  /** Controlled open state; leave out for an uncontrolled overlay. */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/** Where a popup sits next to its trigger. */
export type Placement = {
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  collisionPadding?: number;
};

export type DialogParts = {
  Trigger: SlotComponent;
  /** The modal content with its backdrop; renders only while open. */
  Popup: (props: PartProps & { backdrop?: PartProps }) => JSX.Element;
  Title: SlotComponent;
  Description: SlotComponent;
  Close: SlotComponent;
  /** Binds a trigger already rendered by the server, without a wrapper. */
  bindTrigger: (element: HTMLElement) => () => void;
};

/**
 * How a dialog presents: `"sheet"` slides up from the bottom of the screen and can be swiped away; `"auto"` does that
 * on small touch screens (decided by core each time it opens; the server renders the dialog).
 */
export type Presentation = "auto" | "dialog" | "sheet";

/**
 * Gives the first focus of an overlay to `element` without a focus ring, unless the last thing the person did was a key
 * (a dialog opened with Enter shows where the focus stands). A tap, a click or a page that opens with the dialog shows
 * none, as a button pressed with the pointer shows none; the next key shows the ring. Core then moves the focus to the
 * same element, which changes nothing. `focusVisible` is a hint the browser may ignore; Chromium and WebKit take it.
 */
export const quietFocus = (element: HTMLElement) => {
  if (isFocusFromKeyboard()) return;
  element.focus({ preventScroll: true, focusVisible: false });
};

/** A modal dialog: focus moves in and stays in, Escape and Close close it, focus returns to the trigger. */
export type DialogOptions = OverlayOptions & {
  modal?: boolean;
  presentation?: Presentation;
  /** `false`: Escape, an outside press, a swipe on a sheet and Android's back gesture do not close it; its parts do. */
  dismissible?: boolean;
  /** A refused dismissal and how it was tried: "escape-key", "outside-press", "back" or "swipe". */
  onDismissAttempt?: (reason: string) => void;
};

/**
 * The moves core plays on a sheet over time (opening, closing, a spring): animations on the document's timeline. The
 * effects that follow a touch screen sheet's scroll (`ScrollTimeline`) run all the time and are no move.
 */
const moves = (element: Element) => element.getAnimations().filter((animation) => animation.timeline === element.ownerDocument.timeline);

/** Names the moves of a step in a popover (`steps.ts`), so `holdSheetBottom` tells them from core's spring. */
export const STEP_MOVE = "k2-step";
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
 * A sheet (a dialog's, or a popover's on the phone) stands on the bottom of the screen. Core answers a change of its
 * content's height with a spring that starts at the old height and moves the whole sheet: for a moment it stands off
 * the bottom, and a tap there hits the backdrop and closes it (#4141). Core offers no way to leave that spring out, so
 * it ends here, before the frame is drawn.
 *
 * Core starts the spring in its own ResizeObserver of the sheet, which may be made before or after this one (its sheet
 * module loads on its own time). So this one only notes the change and observes a part inside the sheet: an
 * observation deeper in the page answers in the next round of the same frame, after every observer of the sheet itself
 * (the ResizeObserver specification's depth rule), and that round ends the spring. The sheet's first height is no change:
 * its opening slides as before.
 */
const holdSheetBottom = (element: HTMLElement) => {
  let height: number | undefined;
  const after = new ResizeObserver(() => {
    after.disconnect();
    for (const animation of moves(element)) if (animation.id !== STEP_MOVE) animation.finish();
  });
  const sizes = new ResizeObserver(() => {
    const now = element.offsetHeight;
    // hidden (core shows a sheet once its module has loaded) or no sheet: the next height it shows is its first
    if (now === 0 || element.getAttribute("data-presentation") !== "sheet") {
      height = undefined;
      return;
    }
    const changed = height !== undefined && now !== height;
    height = now;
    const inside = [...element.children].find((part) => part.getClientRects().length > 0);
    if (changed && inside) after.observe(inside);
  });
  sizes.observe(element);
  onCleanup(() => {
    sizes.disconnect();
    after.disconnect();
  });
};

/**
 * Only a person's touch moves a sheet. On a touch screen core lets the sheet's host scroll (its scroll-snap way): a
 * swipe down scrolls the host and closes the sheet. A script's scroll of something inside the sheet into view
 * (`scrollIntoView`, a focus) scrolls that host too and closed the resting sheet (#4167). So a scroll of the host that
 * no touch moved, while core moves nothing itself (no animation of the sheet or of its host, such as its slide above an
 * on-screen keyboard), is put back: the sheet's bottom on the bottom of the window, once a frame at most.
 *
 * A swipe and its glide after the finger left stay as they are: the glide counts only after a touch that scrolled the
 * host. A tap scrolls nothing, so the scroll its press starts (a calendar's step that scrolls its day into view) is a
 * script's and is put back. Only touch moves the host: a wheel or the keys on a touch screen are put back too.
 */
export const holdSheetOpen = (element: HTMLElement) => {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) return;
  let touched = false;
  // the touch scrolled the host: a swipe, which glides on after the finger left
  let dragged = false;
  let gliding = false;
  // one correction a frame, so the host and its snap do not answer each other within it
  let corrected = false;
  let glide = 0;
  // a swipe's glide ends when the host has not scrolled for a moment
  const glideOn = () => {
    gliding = true;
    view.clearTimeout(glide);
    glide = view.setTimeout(() => {
      gliding = false;
    }, 150);
  };
  const touchStart = () => {
    touched = true;
    dragged = false;
  };
  const touchEnd = () => {
    touched = false;
    if (dragged) glideOn();
    dragged = false;
  };
  const scroll = (event: Event) => {
    const host = element.parentElement;
    if (event.target !== host || !host) return;
    if (touched) {
      dragged = true;
      return glideOn();
    }
    if (gliding) return glideOn();
    if (element.getAttribute("data-presentation") !== "sheet" || element.hidden) return;
    if (moves(element).length > 0 || moves(host).length > 0 || corrected) return;
    const floor = view.visualViewport ? view.visualViewport.offsetTop + view.visualViewport.height : view.innerHeight;
    const drop = element.getBoundingClientRect().bottom - floor;
    if (Math.abs(drop) <= 1) return;
    corrected = true;
    view.requestAnimationFrame(() => {
      corrected = false;
    });
    host.scrollTop += drop;
  };
  doc.addEventListener("touchstart", touchStart, { capture: true, passive: true });
  doc.addEventListener("touchend", touchEnd, { capture: true, passive: true });
  doc.addEventListener("touchcancel", touchEnd, { capture: true, passive: true });
  doc.addEventListener("scroll", scroll, { capture: true, passive: true });
  onCleanup(() => {
    view.clearTimeout(glide);
    doc.removeEventListener("touchstart", touchStart, { capture: true });
    doc.removeEventListener("touchend", touchEnd, { capture: true });
    doc.removeEventListener("touchcancel", touchEnd, { capture: true });
    doc.removeEventListener("scroll", scroll, { capture: true });
  });
};

export function useDialog(options: () => DialogOptions = () => ({})): DialogParts {
  // An async action in the dialog announces that it is waiting; core's own text is English only.
  const t = useCoreBehaviorMessages();
  const handle = usePrimitive(dialogPrimitive, () => {
    const { onDismissAttempt, ...given } = options();
    return {
      ...given,
      pendingAnnouncement: t().loading,
      onDismissAttempt: onDismissAttempt && ((details: { reason: string }) => onDismissAttempt(details.reason)),
    };
  });
  const Backdrop = popupComponent(handle, "backdrop");
  const Content = popupComponent(handle, "content");
  return {
    Trigger: slotComponent(handle, "trigger", "button"),
    Popup: (props) => (
      <>
        <Backdrop {...(props.backdrop ?? {})} />
        <Content
          {...props}
          ref={(element: HTMLElement) => {
            holdSheetBottom(element);
            holdSheetOpen(element);
            props.ref?.(element);
          }}
          backdrop={undefined}
        />
      </>
    ),
    Title: slotComponent(handle, "title", "h2"),
    Description: slotComponent(handle, "description", "p"),
    Close: slotComponent(handle, "close", "button"),
    bindTrigger: (element) => bindSlot(handle, "trigger", {}, element),
  };
}

export type DrawerParts = Omit<DialogParts, "Description">;

/**
 * A modal panel from an edge of the window: focus moves in and stays in, Escape, a press beside it and a swipe back
 * toward its edge close it, focus returns to the trigger. Core's drawer.
 */
export type DrawerOptions = OverlayOptions & {
  /** The edge it comes from; `"start"` and `"end"` follow the writing direction. */
  side?: "start" | "end" | "top" | "bottom";
};

export function useDrawer(options: () => DrawerOptions = () => ({})): DrawerParts {
  const t = useCoreBehaviorMessages();
  const handle = usePrimitive(drawerPrimitive, () => ({ ...options(), pendingAnnouncement: t().loading }));
  const Backdrop = popupComponent(handle, "backdrop");
  const Content = popupComponent(handle, "content");
  return {
    Trigger: slotComponent(handle, "trigger", "button"),
    Popup: (props) => (
      <>
        <Backdrop {...(props.backdrop ?? {})} />
        <Content {...props} backdrop={undefined} />
      </>
    ),
    Title: slotComponent(handle, "title", "h2"),
    Close: slotComponent(handle, "close", "button"),
    bindTrigger: (element) => bindSlot(handle, "trigger", {}, element),
  };
}

export type MenuParts = {
  Trigger: SlotComponent;
  /** The menu with its items; renders only while open. Takes `Placement` props. */
  Popup: SlotComponent;
  /** One action; `value` names it in `onAction`, `label` feeds typeahead. */
  Item: SlotComponent;
  Separator: SlotComponent;
  Group: SlotComponent;
  GroupLabel: SlotComponent;
};

/** An action menu: arrows, Home, End, typeahead, Escape and focus return come from core. */
export function useMenu(options: () => OverlayOptions & { onAction?: (value: string) => void } = () => ({})): MenuParts {
  const t = useCoreBehaviorMessages();
  const handle = usePrimitive(menuPrimitive, () => {
    const given = options();
    const onAction = given.onAction;
    return { ...given, pendingAnnouncement: t().loading, onAction: onAction && ((value: unknown) => onAction(String(value))) };
  });
  return {
    Trigger: slotComponent(handle, "trigger", "button"),
    Popup: popupComponent(handle, "content"),
    Item: slotComponent(handle, "item", "div"),
    Separator: slotComponent(handle, "separator", "div"),
    Group: slotComponent(handle, "group", "div"),
    GroupLabel: slotComponent(handle, "group-label", "div"),
  };
}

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

export type QuestionParts<Payload> = Omit<DialogParts, "Trigger" | "bindTrigger"> & {
  /** What is asked now; read it while the dialog shows (it renders only while open). */
  payload: () => Payload | undefined;
};

export type Question<Payload> = {
  /** Asks and resolves `true` when the Close part with `value="confirm"` answers, `false` on any other close. */
  ask: (payload: Payload) => Promise<boolean>;
  /** The alert dialog that answers: render it once. Never a sheet; an outside press does not close it. */
  useDialog: () => QuestionParts<Payload>;
};

/**
 * A question any code can ask (`if (await question.ask(…)) …`), answered by one alert dialog rendered elsewhere, one
 * question at a time. Core's `createConfirm`; focus starts on the first Close part, the least destructive answer.
 */
export function createQuestion<Payload>(): Question<Payload> {
  const confirm = createConfirm<Payload>();
  return {
    ask: (payload) => confirm(payload),
    useDialog: () => {
      const t = useCoreBehaviorMessages();
      const handle = usePrimitive(alertDialogPrimitive, () => ({ controller: confirm.controller, pendingAnnouncement: t().loading }));
      const Backdrop = popupComponent(handle, "backdrop");
      const Content = popupComponent(handle, "content");
      return {
        Popup: (props) => (
          <>
            <Backdrop {...(props.backdrop ?? {})} />
            <Content {...props} backdrop={undefined} />
          </>
        ),
        Title: slotComponent(handle, "title", "h2"),
        Description: slotComponent(handle, "description", "p"),
        Close: slotComponent(handle, "close", "button"),
        payload: () => confirm.controller.getPayload(),
      };
    },
  };
}
