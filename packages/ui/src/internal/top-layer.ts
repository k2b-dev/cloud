/**
 * Popovers and modal dialogs, also where the browser lacks part of them: Safari has the popover calls and
 * `:popover-open` since 17, and `:modal` since 15.6. Every call and selector for them goes through this file, because an
 * unknown selector throws and would end the script that asks (`old-browser-bundles` finds one that does not).
 *
 * In such a browser a popover keeps its place in the page, and a style of its own shows and hides it. Nothing closes it
 * on a press outside.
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
  const states = open ? { oldState: "closed", newState: "open" } : { oldState: "open", newState: "closed" };
  const say = (name: string, cancelable = false) => element.dispatchEvent(Object.assign(new Event(name, { cancelable }), states));
  if (!say("beforetoggle", open)) return;
  element.toggleAttribute(OPEN, open);
  const display = (value: string) => element.style.setProperty("display", value, "important");
  display(open ? "" : "none");
  // Some styles show a popover only through `:popover-open`, which this browser drops together with its rule.
  if (open && getComputedStyle(element).display === "none") display("block");
  // As in the browser, a task later.
  setTimeout(say, 0, "toggle");
};

/** Whether the browser shows this popover above the page itself. */
export const hasPopovers = (element: HTMLElement): boolean => typeof element.showPopover === "function";

/** Only a browser that does not know the selector is helped out, so both always say the same about a popover. */
const turn = (element: HTMLElement, open: boolean): void => {
  if (POPOVER_OPEN !== ":popover-open") toggleByHand(element, open);
  else if (hasPopovers(element)) element[open ? "showPopover" : "hidePopover"]();
};
export const showPopover = (element: HTMLElement): void => turn(element, true);
export const hidePopover = (element: HTMLElement | undefined): void => {
  if (element) turn(element, false);
};
