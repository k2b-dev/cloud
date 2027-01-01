/**
 * Popovers and modal dialogs, also where the browser lacks part of them: Safari has the popover calls and
 * `:popover-open` since 17, and `:modal` since 15.6. Every call and selector for them goes through this file, because an
 * unknown selector throws and would end the script that asks (`old-browser-bundles` finds one that does not).
 *
 * In such a browser a popover keeps its place in the page, and its own style shows and hides it. Nothing closes it on a
 * press outside.
 */
const OPEN = "data-k2b-popover-open";
/** Only a browser that says no gets the other selector. The server and a test page without `CSS` keep the real one. */
const unknown = (selector: string): boolean => typeof CSS !== "undefined" && !!CSS.supports && !CSS.supports(`selector(${selector})`);

/** Matches a popover that is open. */
export const POPOVER_OPEN: string = /* @__PURE__ */ unknown(":popover-open") ? `[${OPEN}]` : ":popover-open";
/** Matches a dialog that is modal; before Safari 15.6, every open dialog. */
export const MODAL: string = /* @__PURE__ */ unknown(":modal") ? ":is(dialog[open])" : ":modal";

const toggleByHand = (element: HTMLElement, open: boolean): void => {
  if (!element.isConnected || element.hasAttribute(OPEN) === open) return;
  const [oldState, newState] = open ? ["closed", "open"] : ["open", "closed"];
  const event = (name: string, cancelable: boolean) => Object.assign(new Event(name, { cancelable }), { oldState, newState });
  if (!element.dispatchEvent(event("beforetoggle", open))) return;
  element.toggleAttribute(OPEN, open);
  if (open) element.style.removeProperty("display");
  else element.style.setProperty("display", "none", "important");
  // As in the browser, a task later.
  setTimeout(() => element.dispatchEvent(event("toggle", false)));
};

/** Whether the browser shows this popover above the page itself. */
export const hasPopovers = (element: HTMLElement): boolean => typeof element.showPopover === "function";

export const showPopover = (element: HTMLElement): void => {
  if (hasPopovers(element)) element.showPopover();
  else toggleByHand(element, true);
};

export const hidePopover = (element: HTMLElement | undefined): void => {
  if (!element) return;
  if (hasPopovers(element)) element.hidePopover();
  else toggleByHand(element, false);
};
