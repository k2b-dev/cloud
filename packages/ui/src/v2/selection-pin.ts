/**
 * Keeps a `SelectionBar` in view where its list does not scroll by itself: a column stacked under or over another one
 * (on the phone, a wrapped `Pane side`), or a list inside a column that scrolls. The list's end can then be far outside
 * the window, so the bar is fixed to the bottom of what is visible instead (v2.css `[data-k2-pinned]`), over the list's
 * width, above any other floating bar it would cover, and the column that scrolls keeps its height free at its end.
 * A list that scrolls by itself keeps its bar in its pane, and so does one in a dialog or outside a workspace.
 * Returns what stops it.
 */
export const pinInView = (bar: HTMLElement): (() => void) => {
  const view = bar.ownerDocument.defaultView;
  const list = bar.parentElement;
  const pane = list?.parentElement;
  const workspace = bar.closest<HTMLElement>(".k2-ws");
  if (!view || !list?.classList.contains("k2-scroll") || !pane || !workspace || bar.closest('[role="dialog"], [role="alertdialog"]'))
    return () => {};
  if (typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined") return () => {};

  let ending: HTMLElement | undefined;
  /** The list had no room of its own at its end: the bar stood there in its flow. Held, so nothing moves. */
  let roomless = false;
  const endAt = (scroller: HTMLElement | undefined) => {
    if (scroller === ending) return;
    if (ending) hold(ending, -1);
    if (scroller) hold(scroller, 1);
    ending = scroller;
  };
  const unpin = () => {
    endAt(undefined);
    if (!bar.hasAttribute("data-k2-pinned")) return;
    bar.removeAttribute("data-k2-pinned");
    if (roomless) list.style.paddingBottom = "";
  };

  const measure = () => {
    frame = 0;
    // the column that scrolls the list; the list's own column where it scrolls by itself
    let scroller: HTMLElement | null = list;
    while (scroller && scroller !== workspace && !/auto|scroll/.test(view.getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    if (!scroller || scroller === list || scroller === workspace || pane.getClientRects().length === 0) return unpin();
    if (!bar.hasAttribute("data-k2-pinned")) {
      roomless =
        view.getComputedStyle(list).paddingBottom === "0px" &&
        !list.querySelector(":scope > .k2-table-scroll:is([data-virtual], [data-grid])");
      bar.setAttribute("data-k2-pinned", "");
      // the room the bar took in the list's flow
      if (roomless) list.style.paddingBottom = "calc(var(--k2-selbar-room) - 12px)";
    }
    const across = pane.getBoundingClientRect();
    bar.style.setProperty("--k2-pin-left", `${across.left}px`);
    bar.style.setProperty("--k2-pin-right", `${view.document.documentElement.clientWidth - across.right}px`);
    let under = view.innerHeight - Math.min(scroller.getBoundingClientRect().bottom, view.innerHeight);
    bar.style.setProperty("--k2-pin-under", `${under}px`);
    endAt(followed(pane, scroller) ? scroller : undefined);
    if (!bar.hasAttribute("data-on")) return;

    // above every other floating bar it would lie on: one of the column beside or below, or a pinned one before it
    const others = [...workspace.querySelectorAll<HTMLElement>(floating)].filter(
      (other) =>
        other !== bar &&
        !(other.hasAttribute("data-k2-pinned") && bar.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        view.getComputedStyle(other).visibility === "visible",
    );
    const own = bar.getBoundingClientRect();
    let bottom = own.bottom;
    for (let moved = true; moved; ) {
      moved = false;
      for (const other of others) {
        const box = other.getBoundingClientRect();
        if (box.height === 0 || box.right <= own.left || box.left >= own.right) continue;
        if (box.top - gap < bottom && box.bottom > bottom - own.height - gap) {
          bottom = box.top - gap;
          moved = true;
        }
      }
    }
    // it never leaves the window at the top
    under += own.bottom - Math.max(bottom, own.height);
    bar.style.setProperty("--k2-pin-under", `${under}px`);
  };
  let frame = 0;
  const later = () => {
    frame ||= view.requestAnimationFrame(measure);
  };
  const sizes = new ResizeObserver(later);
  for (const element of [bar, list, pane, workspace]) sizes.observe(element);
  const looks = new MutationObserver((records) => {
    // its own writes are no change
    if (records.some((record) => record.target !== bar || record.attributeName !== "style")) later();
  });
  looks.observe(workspace, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-on", "data-failed", "hidden"] });
  view.document.addEventListener("scroll", later, { capture: true, passive: true });
  view.addEventListener("resize", later);
  measure();
  return () => {
    view.cancelAnimationFrame(frame);
    sizes.disconnect();
    looks.disconnect();
    view.document.removeEventListener("scroll", later, { capture: true });
    view.removeEventListener("resize", later);
    unpin();
  };
};

const floating = ".k2-selbar[data-on], .k2-scroll > .k2-unsaved, .k2-actionbar, .k2-floatbar";
const gap = 8;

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
