import { coveredForEscape, inFrontOf, standAbove } from "../../internal/open-layers";
import { hidePopover, MODAL, POPOVER_OPEN, showPopover } from "../../internal/top-layer";
import { isVisible } from "../../internal/visible";
import type { Clock } from "./clock";

/** Whether someone can see and use it. What the page hides or locks takes no Escape, and takes none away from what shows. */
export const isShown = (element: Element): boolean => isVisible(element, { visibilityProperty: true }) && !element.closest("[inert]");

/** What the page put into the calendar: the controls in its head, and what stands in place of the days. */
const OF_PAGE = ".k2-tcal-controls, .k2-tcal-instead";
/** Clicks there mean what the page says, and nothing of the calendar. */
export const isOfPage = (target: EventTarget | null): boolean => target instanceof Element && target.closest(OF_PAGE) !== null;
/** Something that a control of the page opened, such as its menu: the keys and the focus in it are its own. */
export const isOpenedByPage = (target: EventTarget | null): boolean => {
  const layer = target instanceof Element ? target.closest("[popover], dialog, [role=dialog], [role=menu]") : null;
  return layer !== null && isOfPage(layer);
};

/**
 * What of the calendar can stand over each other: the window for something new, the card of an entry or the list of a day,
 * and something that a finger or the mouse carries. Escape closes only what came last. `open-layers.ts` knows the order of
 * everything that opened on the page, so a second calendar and the questions of the page count as well.
 */
export const isInFront = (layer: Element): boolean =>
  !coveredForEscape(layer) &&
  ![...document.querySelectorAll(`.k2-tcal-window${POPOVER_OPEN}`)].some((other) => isShown(other) && inFrontOf(layer, other));

/**
 * Runs `gone` as soon as the page hides `element` in any way, also with a style far above it, and stops then. No event tells
 * of a style, so it asks in every frame: use it only while something small is open. What is only locked, such as below a
 * question of the page, still shows.
 */
export const onceHidden = (clock: Clock, element: Element, gone: () => void): (() => void) => {
  let cancel = () => {};
  const look = () => {
    if (!isVisible(element, { visibilityProperty: true })) return gone();
    cancel = clock.frame(look);
  };
  cancel = clock.frame(look);
  return () => cancel();
};

/**
 * Runs `covered` whenever something around `element` comes to the front of the page: a dialog or a popover that opens
 * again, or a full screen. The browser puts it above everything that was open before, also above what is open in it.
 */
export const onceCovered = (element: Element, covered: () => void): (() => void) => {
  const stop = new AbortController();
  const isAround = (other: EventTarget | null) => other instanceof Element && other !== element && other.contains(element);
  const opened = (event: Event) => {
    // A dialog says so with its attribute, because not every browser has this event for it.
    if ("newState" in event && event.newState === "open" && isAround(event.target) && !(event.target instanceof HTMLDialogElement))
      covered();
  };
  document.addEventListener("toggle", opened, { capture: true, signal: stop.signal });
  document.addEventListener("fullscreenchange", () => isAround(document.fullscreenElement) && covered(), { signal: stop.signal });
  const watch = new MutationObserver((changes) => {
    if (changes.some(({ target }) => target instanceof Element && target.matches(MODAL))) covered();
  });
  for (let dialog = element.closest("dialog"); dialog; dialog = dialog.parentElement?.closest("dialog") ?? null)
    watch.observe(dialog, { attributeFilter: ["open"] });
  return () => {
    stop.abort();
    watch.disconnect();
  };
};

/**
 * Shows a small window in front of everything and keeps it there, also when something around it comes to the front again;
 * `raised` runs then, because the focus is lost. Every time it joins the open layers of the page anew, so that a press in
 * it is none beside the dialog that has just opened again.
 */
export const showInFront = (root: HTMLElement, raised: () => void): (() => void) => {
  let leave = () => {};
  const show = () => {
    leave();
    showPopover(root);
    leave = standAbove(root, () => root.matches(POPOVER_OPEN) && isShown(root));
  };
  show();
  const stop = onceCovered(root, () => {
    hidePopover(root);
    show();
    raised();
  });
  return () => {
    stop();
    leave();
  };
};
