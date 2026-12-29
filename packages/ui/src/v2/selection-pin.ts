import { stackOf, writeStack } from "./tray-stack";

/**
 * Keeps a `SelectionBar` in view where its list does not scroll by itself: a column stacked under or over another one
 * (on the phone, a wrapped `Pane side`), or a list inside a column that scrolls. The list's end can then be far outside
 * the window, so the bar is fixed to the bottom of what is visible instead (v2.css `[data-k2-pinned]`), over the list's
 * width, above any other bar at the bottom it would cover (`bottomBars`), and the column that scrolls keeps its height
 * free at its end. A list that scrolls by itself keeps its bar in its pane, and so does one in a dialog or outside a
 * workspace.
 *
 * A `fixed` box stands against the window, except in a browser that holds it in a size container such as the pane
 * (Chrome before 129, Safari before 18). The bar does not ask which it is: a hidden child that fills its frame
 * (`.k2-selbar-origin`) says where the frame stands, and the bar's place is written from there. A scroll that cannot move
 * the bar reads nothing, and one that leaves its place as it is writes nothing.
 *
 * It also says how much room the pinned bar takes at the window's lower edge (`--k2-stack-selbar` on the workspace: up
 * to the bar's top and 8 px more), so the toasts and the `ProgressTray` of a phone stand above it, whatever lifted it.
 * Returns what stops it.
 */
export const pinInView = (bar: HTMLElement): (() => void) => {
  const view = bar.ownerDocument.defaultView;
  const list = bar.parentElement;
  const pane = list?.parentElement;
  const workspace = bar.closest<HTMLElement>(".k2-ws");
  const origin = bar.querySelector(":scope > .k2-selbar-origin");
  if (!view || !list?.classList.contains("k2-scroll") || !pane || !origin || !workspace) return () => {};
  if (bar.closest('[role="dialog"], [role="alertdialog"]')) return () => {};
  if (typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return () => {};

  /** The column that scrolls the list, while the bar is pinned. */
  let scroller: HTMLElement | undefined;
  /** The other bars the pinned one must not lie on. */
  let others: HTMLElement[] = [];
  /** Whether a scroll can change the bar's place while the column itself scrolls. */
  let moving = false;
  let ending: HTMLElement | undefined;
  /** The list had no room of its own at its end: the bar stood there in its flow. Held, so nothing moves. */
  let roomless = false;
  /** What stands in the bar's style now. */
  const written = { left: 0, width: 0, under: 0 };
  const write = (name: keyof typeof written, value: number) => {
    // a hundredth of a pixel is no other place
    if (Math.abs(written[name] - value) < 0.01) return false;
    written[name] = value;
    bar.style.setProperty(`--k2-pin-${name}`, `${value}px`);
    return true;
  };
  /** The room the bar takes at the window's lower edge; 0 while it takes none. */
  let taken = 0;
  const take = (room: number) => {
    if (Math.abs(taken - room) < 0.01) return;
    taken = room;
    const stack = stackOf(workspace, pins);
    if (room > 0) stack.set(bar, room);
    else stack.delete(bar);
    writeStack(workspace, stack, "--k2-stack-selbar", gap);
  };
  const endAt = (next: HTMLElement | undefined) => {
    if (next === ending) return;
    if (ending) hold(ending, -1);
    if (next) hold(next, 1);
    ending = next;
  };
  // a frame that holds a `fixed` box also clips it and paints it under what follows: the pane gives both up
  const over = (on: boolean) => {
    if (pane.hasAttribute("data-k2-pin-over") !== on) pane.toggleAttribute("data-k2-pin-over", on);
  };
  const unpin = () => {
    scroller = undefined;
    others = [];
    moving = false;
    endAt(undefined);
    over(false);
    take(0);
    if (!bar.hasAttribute("data-k2-pinned")) return;
    bar.removeAttribute("data-k2-pinned");
    if (roomless) list.style.paddingBottom = "";
  };

  /** Where the pinned bar stands. All reads first, then what changed. */
  const place = () => {
    frame = 0;
    if (!scroller) return;
    const across = pane.getBoundingClientRect();
    const column = scroller.getBoundingClientRect();
    const frameBox = origin.getBoundingClientRect();
    const own = bar.getBoundingClientRect();
    const held =
      Math.abs(frameBox.top) > 0.5 ||
      Math.abs(frameBox.left) > 0.5 ||
      Math.abs(frameBox.height - view.innerHeight) > 1 ||
      Math.abs(frameBox.width - view.document.documentElement.clientWidth) > 1;
    moving = held;
    // the room the stylesheet keeps under the bar (22 px, 16 px and the safe area, beside the phone's navigation)
    const rest = frameBox.bottom - written.under - own.bottom;
    const floor = Math.min(column.bottom, view.innerHeight) - rest;
    let bottom = floor;
    const boxes = bar.hasAttribute("data-on")
      ? others.map((other) => {
          // one that sticks or stands in the column moves with a scroll
          moving ||= view.getComputedStyle(other).position !== "fixed";
          return other.getBoundingClientRect();
        })
      : [];
    for (let lifted = true; lifted; ) {
      lifted = false;
      for (const box of boxes) {
        if (box.height === 0 || box.right <= own.left || box.left >= own.right) continue;
        if (box.top - gap < bottom && box.bottom > bottom - own.height - gap) {
          bottom = box.top - gap;
          lifted = true;
        }
      }
    }
    // it never leaves the window at the top
    if (bottom < floor) bottom = Math.max(bottom, Math.min(own.height, floor));
    over(held);
    take(bar.hasAttribute("data-on") && bottom > 0 ? view.innerHeight - bottom + own.height : 0);
    const shifted = [write("left", across.left - frameBox.left), write("width", across.width)];
    write("under", frameBox.bottom - rest - bottom);
    // what it lies over was asked at its old place across
    if (shifted.includes(true)) later();
  };

  /** The page or a size changed: which column scrolls the list, and what stands around the bar. */
  const settle = () => {
    let found: HTMLElement | null = list;
    while (found && found !== workspace && !/auto|scroll/.test(view.getComputedStyle(found).overflowY)) found = found.parentElement;
    if (!found || found === list || found === workspace || pane.getClientRects().length === 0) return unpin();
    scroller = found;
    if (!bar.hasAttribute("data-k2-pinned")) {
      roomless =
        view.getComputedStyle(list).paddingBottom === "0px" &&
        !list.querySelector(":scope > .k2-table-scroll:is([data-virtual], [data-grid])");
      bar.setAttribute("data-k2-pinned", "");
      // the room the bar took in the list's flow
      if (roomless) list.style.paddingBottom = "calc(var(--k2-selbar-room) - 12px)";
    }
    endAt(followed(pane, found) ? found : undefined);
    // the bars of the column beside or below, and pinned ones before this one; one in a sheet over the page is no
    // neighbour of a bar under it
    const sheet = bar.closest('[data-phone="sheet"]');
    const next = [...workspace.querySelectorAll<HTMLElement>(bottomBars)].filter((other) => {
      if (other === bar || other.closest('[data-phone="sheet"]') !== sheet) return false;
      if (other.hasAttribute("data-k2-pinned") && bar.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) return false;
      const style = view.getComputedStyle(other);
      // a foot that is not fixed here is content at the end of its column
      return style.visibility === "visible" && style.position !== "static" && style.position !== "relative";
    });
    for (const other of others) if (!next.includes(other)) sizes.unobserve(other);
    for (const other of next) if (!others.includes(other)) sizes.observe(other);
    others = next;
    place();
  };

  let frame = 0;
  let changed = false;
  const run = () => {
    const full = changed;
    changed = false;
    if (full) {
      frame = 0;
      settle();
    } else place();
  };
  const later = () => {
    frame ||= view.requestAnimationFrame(run);
  };
  const again = () => {
    changed = true;
    later();
  };
  const scrolled = (event: Event) => {
    if (!scroller) return;
    const target = event.target;
    // only a scroll around the column moves the column; inside it, only a bar that scrolls or a held frame moves
    if (!moving && target instanceof Node && (target === scroller || !target.contains(scroller))) return;
    later();
  };
  const sizes = new ResizeObserver(again);
  for (const element of [bar, list, pane, workspace]) sizes.observe(element);
  const looks = new MutationObserver(again);
  looks.observe(workspace, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-on", "data-failed", "data-foot-fixed", "data-detail-open", "hidden"],
  });
  view.document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  view.addEventListener("resize", again);
  settle();
  return () => {
    view.cancelAnimationFrame(frame);
    sizes.disconnect();
    looks.disconnect();
    view.document.removeEventListener("scroll", scrolled, { capture: true });
    view.removeEventListener("resize", again);
    unpin();
  };
};

/**
 * Every bar that stands at the bottom of a column or of the window. A rule of v2.css that fixes or sticks something to a
 * bottom names it here, or in the test that says why it needs no room (v2-css.test.ts).
 */
export const bottomBars = ".k2-selbar[data-on], .k2-scroll > .k2-unsaved, .k2-actionbar, .k2-floatbar, .k2-scroll > [data-foot-fixed]";
const gap = 8;
/** The room every pinned bar of a workspace takes, kept on it (tray-stack.ts, `stackOf`). */
const pins = Symbol.for("k2b.ui.v2.selbarStack");

/** Whether something shows after the pane in the column that scrolls it. */
const followed = (pane: Element, scroller: Element): boolean => {
  for (let element: Element | null = pane; element && element !== scroller; element = element.parentElement)
    for (let next = element.nextElementSibling; next; next = next.nextElementSibling)
      if (next.getBoundingClientRect().height > 1) return true;
  return false;
};

/** The room at the end of a column that scrolls, held by every pinned bar over it (v2.css `[data-k2-selbar-end]`). */
const hold = (scroller: HTMLElement, by: 1 | -1) => {
  const held = Number(scroller.getAttribute("data-k2-selbar-end") || "0") + by;
  if (held > 0) scroller.setAttribute("data-k2-selbar-end", String(held));
  else scroller.removeAttribute("data-k2-selbar-end");
};
