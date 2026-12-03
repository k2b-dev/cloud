/**
 * The head that scrolls away (`Pane headScrolls`): the record's head stands first in the pane's column and scrolls with
 * it; its line (`RecordHead`, `.k2-ohead-line`) shows over the pane's top while no more of the head is in sight than
 * the part of the column the line covers. The state depends on the scroll alone: nothing changes a height, so showing
 * the line cannot move the scroll, and it changes once on the way down and once on the way back. The server draws the
 * full head and the line unseen and `inert`; this module says which of the two shows (`data-head-rolled` on the pane)
 * and takes `inert` from the line while it shows, so its deeds are what they look like: there to press and to reach
 * with the Tab key. While it watches, the pane says so (`data-head-watched`).
 */

const watched = new WeakSet<HTMLElement>();
const controls = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";

/**
 * The deeds that show now, in the line or in the head, are the only ones within reach: the others are `inert` (no Tab
 * stop, nothing for assistive technology), so each deed is there once. A deed that has the focus hands it to its twin
 * on the other side (the same place among the deeds; the way back to the way back) before it leaves reach.
 */
const swap = (pairs: readonly (readonly [HTMLElement | null, HTMLElement | null])[], rolled: boolean) => {
  for (const [inHead, inLine] of pairs) {
    if (!inHead || !inLine) continue;
    const [leaving, coming] = rolled ? [inHead, inLine] : [inLine, inHead];
    const focused = document.activeElement;
    coming.inert = false;
    if (focused instanceof HTMLElement && leaving.contains(focused)) {
      const index = [...leaving.querySelectorAll(controls)].indexOf(focused);
      const twin = [...coming.querySelectorAll<HTMLElement>(controls)][Math.max(0, index)];
      twin?.focus({ preventScroll: true });
    }
    leaving.inert = true;
  }
};

export const watchHeadScroll = (pane: HTMLElement): (() => void) => {
  const scroll = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
  if (!scroll || watched.has(pane)) return () => {};
  watched.add(pane);
  let observer: IntersectionObserver | undefined;
  let head: HTMLElement | null = null;
  let line: HTMLElement | null = null;
  let covered = -1;

  /** Watches the head that stands now, against the part of the column its line covers. */
  const observe = () => {
    const nextHead = scroll.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-ohead');
    const nextLine = scroll.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-ohead-line');
    // the line covers its own height of the pane's top, less what stands above the column (the way back on the phone)
    // (the pane is the offset parent of its column: v2.css places it for its line)
    const nextCovered = nextLine ? Math.max(0, Math.round(nextLine.offsetHeight - scroll.offsetTop)) : 0;
    if (nextHead === head && nextLine === line && nextCovered === covered) return;
    [head, line, covered] = [nextHead, nextLine, nextCovered];
    observer?.disconnect();
    if (!head || !line) {
      pane.removeAttribute("data-head-rolled");
      return;
    }
    const [shown, block] = [line, head];
    observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const rolled = !entry.isIntersecting;
        pane.toggleAttribute("data-head-rolled", rolled);
        // the line's deeds and the head's, and its way back and the pane's (which the line covers), are within reach
        // one side at a time; unseen, the whole line is out of reach
        const back = shown.querySelector<HTMLElement>(".k2-ohead-line-back");
        // the line comes within reach before a deed hands it the focus, and leaves it only after
        if (rolled) shown.inert = false;
        swap(
          [
            [
              block.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end"),
              shown.querySelector<HTMLElement>(".k2-ohead-line-end"),
            ],
            [back ? pane.querySelector<HTMLElement>(":scope > .k2-pane-back") : null, back],
          ],
          rolled,
        );
        if (!rolled) shown.inert = true;
      },
      { root: scroll, rootMargin: `-${covered}px 0px 0px 0px` },
    );
    observer.observe(head);
  };
  // a new head (another record), or a line of another height (phone and desktop), watched anew; only the column's own
  // children and the head's place are watched, never the rows of the column
  let slot: Element | null | undefined;
  const changes = new MutationObserver(() => {
    watchSlot();
    observe();
  });
  const watchSlot = () => {
    const next = scroll.querySelector(':scope > [data-slot="head"]');
    if (next === slot) return;
    slot = next;
    changes.disconnect();
    changes.observe(scroll, { childList: true });
    if (slot) changes.observe(slot, { childList: true });
  };
  watchSlot();
  observe();
  const sizes = new ResizeObserver(observe);
  sizes.observe(pane);
  // What takes the focus never stands behind the line or the tabs under it, also a link in the head itself (a fact, the
  // problem) that the line covers. `scroll-padding-top` (v2.css) says so to a browser that keeps it when it scrolls to
  // the focus; one that does not (WebKit) is moved here by what is left.
  const reveal = (event: FocusEvent) => {
    const target = event.target;
    if (!pane.hasAttribute("data-head-rolled") || !(target instanceof Element) || target.closest(".k2-ohead-line, .k2-ohead-tabs")) return;
    const cover = target.closest(".k2-ohead") ? line : (scroll.querySelector(':scope > [data-slot="head"] > .k2-ohead-tabs') ?? line);
    const hidden = (cover?.getBoundingClientRect().bottom ?? 0) - target.getBoundingClientRect().top;
    if (hidden > 0) scroll.scrollTop -= Math.ceil(hidden);
  };
  scroll.addEventListener("focusin", reveal);
  pane.setAttribute("data-head-watched", "");
  return () => {
    scroll.removeEventListener("focusin", reveal);
    observer?.disconnect();
    changes.disconnect();
    sizes.disconnect();
    watched.delete(pane);
    pane.removeAttribute("data-head-rolled");
    pane.removeAttribute("data-head-watched");
    if (line) line.inert = true;
    const end = head?.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end");
    if (end) end.inert = false;
    const back = pane.querySelector<HTMLElement>(":scope > .k2-pane-back");
    if (back) back.inert = false;
  };
};
