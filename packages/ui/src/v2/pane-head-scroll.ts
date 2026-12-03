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
/** What opens from a deed: its menu, popover, list or dialog. Their insides are never deeds of the head or the line. */
const popups = "[popover], [role='menu'], [role='listbox'], [role='dialog'], [role='alertdialog']";

/** The deeds of one side, in order: what opens from them is no deed of its own. */
const deeds = (side: HTMLElement) =>
  [...side.querySelectorAll<HTMLElement>(controls)].filter((control) => {
    const popup = control.closest(popups);
    return !popup || !side.contains(popup);
  });

/** A modal dialog is open: the page behind it is out of reach, its focus comes back when it closes. */
const modalOpen = () =>
  document.querySelector(":modal, [role='dialog'][aria-modal='true'], [role='alertdialog'][aria-modal='true']") !== null;

/**
 * The deed of `side` the focus belongs to: the deed itself, or the deed whose menu, popover or list holds the focus (in
 * the side as a native popover, or elsewhere in a layer of the page).
 */
const owner = (side: HTMLElement): HTMLElement | undefined => {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return;
  const own = deeds(side);
  if (own.includes(focused)) return focused;
  if (!focused.closest(popups)) return;
  return own.find((deed) => deed.getAttribute("aria-expanded") === "true");
};

/** Closes what opened from the deeds of `side` (as a light dismiss does): its native popovers, or by Escape. */
const close = (side: HTMLElement) => {
  for (const deed of deeds(side)) {
    if (deed.getAttribute("aria-expanded") !== "true") continue;
    const popup = document.getElementById(deed.getAttribute("aria-controls") ?? "");
    if (popup?.matches(":popover-open")) popup.hidePopover();
    else (popup ?? deed).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  }
  for (const popup of side.querySelectorAll<HTMLElement>("[popover]")) if (popup.matches(":popover-open")) popup.hidePopover();
};

/**
 * The deeds that show now, in the line or in the head, are the only ones within reach: the others are `inert` (no Tab
 * stop, nothing for assistive technology), so each deed is there once. A deed that has the focus, or whose menu has
 * it, hands it to its twin on the other side (the same place among the deeds; the way back to the way back); then its
 * side leaves reach, and only then does its open menu close: a menu that gives the focus back on its way out finds its
 * deed out of reach, so the focus stays with the twin and nothing scrolls to the deed. While a modal dialog is open
 * nothing changes: its focus returns to the deed that opened it, and the next focus in the pane settles the sides.
 */
const swap = (pairs: readonly (readonly [HTMLElement | null, HTMLElement | null])[], rolled: boolean) => {
  if (modalOpen()) return false;
  for (const [inHead, inLine] of pairs) {
    if (!inHead || !inLine) continue;
    const [leaving, coming] = rolled ? [inHead, inLine] : [inLine, inHead];
    coming.inert = false;
    const deed = owner(leaving);
    const twin = deed ? deeds(coming)[Math.max(0, deeds(leaving).indexOf(deed))] : undefined;
    twin?.focus({ preventScroll: true });
    leaving.inert = true;
    close(leaving);
    // a menu that gives the focus back on its way out, and finds its deed out of reach, may hand it elsewhere
    if (twin && document.activeElement !== twin) twin.focus({ preventScroll: true });
  }
  return true;
};

export const watchHeadScroll = (pane: HTMLElement): (() => void) => {
  const scroll = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
  if (!scroll || watched.has(pane)) return () => {};
  watched.add(pane);
  let observer: IntersectionObserver | undefined;
  let head: HTMLElement | null = null;
  let line: HTMLElement | null = null;
  let covered = -1;

  /**
   * Puts the sides within reach as the head stands now: the line's deeds and the head's, and its way back and the
   * pane's (which the line covers), one side at a time; unseen, the whole line is out of reach. Again after a modal
   * dialog, when the focus it gives back comes into the pane.
   */
  const settle = () => {
    if (!head || !line) return;
    const rolled = pane.hasAttribute("data-head-rolled");
    const back = line.querySelector<HTMLElement>(".k2-ohead-line-back");
    // the line comes within reach before a deed hands it the focus, and leaves it only after
    if (rolled) line.inert = false;
    const settled = swap(
      [
        [head.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end"), line.querySelector<HTMLElement>(".k2-ohead-line-end")],
        [back ? pane.querySelector<HTMLElement>(":scope > .k2-pane-back") : null, back],
      ],
      rolled,
    );
    if (!rolled && settled) line.inert = true;
  };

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
    observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        pane.toggleAttribute("data-head-rolled", !entry.isIntersecting);
        settle();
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
  // problem) that the line covers. Not the head's deeds: while the line shows they are out of reach, and a focus there
  // is a menu giving it back on its way out, which `settle` hands on to the line. `scroll-padding-top` (v2.css) says so to a browser that keeps it when it scrolls to
  // the focus; one that does not (WebKit) is moved here by what is left.
  const reveal = (event: FocusEvent) => {
    const target = event.target;
    if (
      !pane.hasAttribute("data-head-rolled") ||
      !(target instanceof Element) ||
      target.closest(".k2-ohead-line, .k2-ohead-tabs, .k2-ohead-end")
    )
      return;
    const cover = target.closest(".k2-ohead") ? line : (scroll.querySelector(':scope > [data-slot="head"] > .k2-ohead-tabs') ?? line);
    const hidden = (cover?.getBoundingClientRect().bottom ?? 0) - target.getBoundingClientRect().top;
    if (hidden > 0) scroll.scrollTop -= Math.ceil(hidden);
  };
  scroll.addEventListener("focusin", reveal);
  pane.addEventListener("focusin", settle);
  pane.setAttribute("data-head-watched", "");
  return () => {
    scroll.removeEventListener("focusin", reveal);
    pane.removeEventListener("focusin", settle);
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
