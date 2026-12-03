/**
 * The head that scrolls away (`Pane headScrolls`): the record's head stands first in the pane's column and scrolls with
 * it; its line (`RecordHead`, `.k2-ohead-line`) shows over the pane's top while no more of the head is in sight than
 * the part of the column the line covers. The state depends on the scroll alone: nothing changes a height, so showing
 * the line cannot move the scroll, and it changes once on the way down and once on the way back. The server draws the
 * full head and the line unseen; this module only says which of the two shows (`data-head-rolled` on the pane).
 */

/** What the line's copies of the head's deeds may not be: stops of their own in the order of the Tab key. */
const focusable = "a[href], button, input, select, textarea, [tabindex]";
const watched = new WeakSet<HTMLElement>();

export const watchHeadScroll = (pane: HTMLElement): (() => void) => {
  const scroll = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
  if (!scroll || watched.has(pane)) return () => {};
  watched.add(pane);
  let observer: IntersectionObserver | undefined;
  let quiet: MutationObserver | undefined;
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
    quiet?.disconnect();
    if (!head || !line) {
      pane.removeAttribute("data-head-rolled");
      return;
    }
    const copies = line;
    const still = () => {
      for (const element of copies.querySelectorAll<HTMLElement>(focusable)) element.tabIndex = -1;
    };
    still();
    quiet = new MutationObserver(still);
    quiet.observe(copies, { childList: true, subtree: true });
    observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) pane.toggleAttribute("data-head-rolled", !entry.isIntersecting);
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
  // What takes the focus never stands behind the line or the tabs under it. `scroll-padding-top` (v2.css) says so to a
  // browser that keeps it when it scrolls to the focus; one that does not (WebKit) is moved here by what is left.
  const reveal = (event: FocusEvent) => {
    const target = event.target;
    if (!pane.hasAttribute("data-head-rolled") || !(target instanceof Element) || target.closest('[data-slot="head"]')) return;
    const cover = scroll.querySelector(':scope > [data-slot="head"] > .k2-ohead-tabs') ?? line;
    const hidden = (cover?.getBoundingClientRect().bottom ?? 0) - target.getBoundingClientRect().top;
    if (hidden > 0) scroll.scrollTop -= Math.ceil(hidden);
  };
  scroll.addEventListener("focusin", reveal);
  return () => {
    scroll.removeEventListener("focusin", reveal);
    observer?.disconnect();
    quiet?.disconnect();
    changes.disconnect();
    sizes.disconnect();
    watched.delete(pane);
    pane.removeAttribute("data-head-rolled");
  };
};
