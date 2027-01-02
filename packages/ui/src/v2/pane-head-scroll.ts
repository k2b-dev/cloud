/**
 * The head that scrolls away (`Pane headScrolls`): the record's head stands first in the pane's column and scrolls with
 * it; its line (`RecordHead`, `.k2-ohead-line`) shows over the pane's top while no more of the head is in sight than
 * the part of the column the line covers. The state depends on the scroll alone: nothing changes a height, so showing
 * the line cannot move the scroll, and it changes once on the way down and once on the way back. The server draws the
 * full head and the line unseen and `inert`; this module says which of the two shows (`data-head-rolled` on the pane)
 * and takes `inert` from the line while it shows, so its deeds are what they look like: there to press and to reach
 * with the Tab key. While it watches, the pane says so (`data-head-watched`).
 *
 * On the phone no line comes: the head scrolls away whole, and a pane with a way back keeps it, with the head's deeds
 * at its end (the line's copy of them, v2.css). There the pane never says `data-head-rolled`, and those deeds and the
 * way back stay within reach.
 */

import { DEV } from "solid-js";
import { isVisible } from "../internal/visible";

const watched = new WeakSet<HTMLElement>();
/** The phone of v2: every width below 1024 px (v2.css, `usePhone`). */
const phoneQuery = "not all and (min-width: 1024px)";
const controls = "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])";
/** What opens from a deed: its menu, popover, list or dialog. Their insides are never deeds of the head or the line. */
const overlays = "[popover], [role='menu'], [role='listbox'], [role='dialog'], [role='alertdialog']";

/** The deeds of one side, in order: what opens from them is no deed of its own. */
const deeds = (side: HTMLElement) =>
  [...side.querySelectorAll<HTMLElement>(controls)].filter((control) => {
    const overlay = control.closest(overlays);
    return !overlay || !side.contains(overlay);
  });

/**
 * The deeds that show now, in the line or in the head, are the only ones within reach: the others are `inert` (no Tab
 * stop, nothing for assistive technology), so each deed is there once. A deed that has the focus hands it to its twin
 * on the other side (the same place among the deeds; the way back to the way back) before its side leaves reach.
 * While the focus is in an overlay (a deed's menu, popover or dialog) the change waits (`waiting`): the side that
 * shows comes within reach, nothing leaves it and nothing closes; when the overlay gives the focus back to its deed,
 * the change follows (`settle`).
 */
const swap = (pairs: readonly (readonly [HTMLElement | null, HTMLElement | null])[], rolled: boolean, waiting: boolean) => {
  for (const [inHead, inLine] of pairs) {
    if (!inHead || !inLine) continue;
    const [leaving, coming] = rolled ? [inHead, inLine] : [inLine, inHead];
    coming.inert = false;
    if (waiting) continue;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement) equivalent(focused, leaving, coming)?.focus({ preventScroll: true });
    leaving.inert = true;
  }
};

/**
 * The same deed on the other side: the same place among its deeds. The head and its line each fold their deeds into a
 * "…" of their own room (bar-fold.ts), so a deed folded there is reached through that side's "…" (its own, or the
 * menu that took the folded deeds), and a "…" of its own that the other side does not have at that place hands on to
 * the first deed it held that stands there, else to that side's "…". A menu of the deeds that took them is a deed.
 */
const equivalent = (deed: HTMLElement, from: HTMLElement, to: HTMLElement) => {
  const ours = deeds(from);
  const theirs = deeds(to);
  const index = ours.indexOf(deed);
  if (index < 0) return undefined;
  const folded = (control: HTMLElement | undefined) => !control || control.hasAttribute("data-k2-folded");
  const more = () => to.querySelector<HTMLElement>(":scope > .k2-bar-fold .k2-btn, [data-k2-fold-host]") ?? undefined;
  if (deed.closest(".k2-bar-fold")) {
    const held = ours.flatMap((control, at) => (control.hasAttribute("data-k2-folded") ? [theirs[at]] : []));
    return held.find((twin) => !folded(twin)) ?? more() ?? theirs[index];
  }
  const twin = theirs[index];
  return folded(twin) ? (more() ?? twin) : twin;
};

export const watchHeadScroll = (pane: HTMLElement): (() => void) => {
  const scroll = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
  if (!scroll || watched.has(pane)) return () => {};
  watched.add(pane);
  let observer: IntersectionObserver | undefined;
  let head: HTMLElement | null = null;
  let line: HTMLElement | null = null;
  let covered = -1;
  // once the watch has stopped, nothing that waited for a frame or a microtask runs on
  let stopped = false;
  const frames = new Set<number>();
  const later = (run: () => void) => {
    const frame = requestAnimationFrame(() => {
      frames.delete(frame);
      if (!stopped) run();
    });
    frames.add(frame);
  };
  const phone = matchMedia(phoneQuery);

  /**
   * Puts the sides within reach as the head stands now: the line's deeds and the head's, and its way back and the
   * pane's (which the line covers), one side at a time; unseen, the whole line is out of reach. Again whenever the focus
   * arrives somewhere: an overlay that held the change gives it back to its deed.
   */
  /**
   * The overlay a change waits for, watched only while it waits: it closes or leaves the page without giving the focus
   * back (the focus falls to the page), and the change follows a frame later, after any focus it does give back.
   */
  let held: { overlay: Element; stop: () => void } | undefined;
  const hold = (overlay: Element | null) => {
    if (held?.overlay === overlay) return;
    held?.stop();
    held = undefined;
    if (!overlay) return;
    const check = () => {
      if (overlay.isConnected && isVisible(overlay) && overlay.contains(document.activeElement)) return;
      hold(null);
      later(settle);
    };
    const watch = new MutationObserver(check);
    watch.observe(overlay, { attributes: true });
    if (overlay.parentNode) watch.observe(overlay.parentNode, { childList: true });
    overlay.addEventListener("toggle", check);
    overlay.addEventListener("close", check);
    held = {
      overlay,
      stop: () => {
        watch.disconnect();
        overlay.removeEventListener("toggle", check);
        overlay.removeEventListener("close", check);
      },
    };
  };

  /** The sides of the deeds: the head's and the line's, the pane's way back and the line's. */
  const sides = () =>
    [
      [
        head?.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end") ?? null,
        line?.querySelector<HTMLElement>(".k2-ohead-line-end") ?? null,
      ],
      [pane.querySelector<HTMLElement>(":scope > .k2-pane-back"), line?.querySelector<HTMLElement>(".k2-ohead-line-back") ?? null],
    ] as const;
  /** The same deed on the other side: the same place among its deeds. */
  const twinOf = (deed: Element) => placeOf(deed)?.twin;
  /** The deed's twin and the side it stands on. */
  const placeOf = (deed: Element) => {
    for (const [one, other] of sides()) {
      if (!one || !other) continue;
      for (const [from, to] of [
        [one, other],
        [other, one],
      ] as const) {
        if (deeds(from).includes(deed as HTMLElement)) return { twin: equivalent(deed as HTMLElement, from, to), side: to };
      }
    }
    return undefined;
  };
  /**
   * The deed that has the focus, or whose overlay has it (its menu, its dialog). Where its place goes away while it
   * holds it (the window turned between the phone and a wider one: the head's deeds give way at the way back, the
   * line's without one), a browser drops the focus to the page, without a word; its twin takes it instead, at once or
   * when the overlay gives it back. A focus or a press elsewhere lets it go.
   */
  let holder: HTMLElement | undefined;
  /** Within reach: drawn (`visibility` too, as the line unseen) and in no `inert` part. */
  const reachable = (deed: HTMLElement) => isVisible(deed, { visibilityProperty: true }) && !deed.closest("[inert]");
  const handOn = () => {
    const deed = holder;
    if (!deed?.isConnected || reachable(deed)) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== deed) return;
    // its twin; where that one has gone too (it drops away on the phone), the last deed within reach on its side ("…")
    const place = placeOf(deed);
    const target = place?.twin && reachable(place.twin) ? place.twin : place && deeds(place.side).filter(reachable).at(-1);
    target?.focus({ preventScroll: true });
  };

  const settle = () => {
    if (stopped || !head || !line) return;
    // an open overlay keeps every side within reach until it gives the focus back, or closes
    const overlay = document.activeElement?.closest(overlays) ?? null;
    const waiting = overlay !== null;
    hold(overlay);
    if (phone.matches) {
      // no line, and nothing that waits for one: the head's deeds, the way back and the deeds at its end are all
      // within reach (v2.css shows the head's or those at the way back's end)
      pane.removeAttribute("data-head-held");
      const end = head.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end");
      if (end) end.inert = false;
      const back = pane.querySelector<HTMLElement>(":scope > .k2-pane-back");
      if (back) back.inert = false;
      line.inert = back === null;
      const lineEnd = line.querySelector<HTMLElement>(".k2-ohead-line-end");
      if (lineEnd) lineEnd.inert = false;
      if (!waiting) handOn();
      // room for two deeds and "…" at the way back's end; the app marks more `wideOnly` and keeps them in its "…"
      if (DEV && back && lineEnd) {
        // a pager's steps have a room of their own there (v2.css)
        const shown = deeds(lineEnd).filter((deed) => isVisible(deed) && !deed.closest(".k2-pager")).length;
        if (shown > 3)
          console.warn(
            `Pane headScrolls: ${shown} deeds at the way back's end on the phone, room for two and "…". Mark the others \`wideOnly\` and keep them in the "…".`,
          );
      }
      return;
    }
    const rolled = pane.hasAttribute("data-head-rolled");
    const back = line.querySelector<HTMLElement>(".k2-ohead-line-back");
    // the line comes within reach before a deed hands it the focus, and leaves it only after
    if (rolled) line.inert = false;
    swap(
      [
        [head.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end"), line.querySelector<HTMLElement>(".k2-ohead-line-end")],
        [back ? pane.querySelector<HTMLElement>(":scope > .k2-pane-back") : null, back],
      ],
      rolled,
      waiting,
    );
    if (!rolled && !waiting) line.inert = true;
    // while it waits, a line within reach stays where it is, so an overlay can give the focus back to its deed
    pane.toggleAttribute("data-head-held", waiting && !line.inert);
    if (!waiting) handOn();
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
        pane.toggleAttribute("data-head-rolled", !phone.matches && !entry.isIntersecting);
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
  // between the phone and a wider window: the head is watched anew, so the line comes or goes as the head stands
  const turned = () => {
    covered = -1;
    head = null;
    observe();
    settle();
    // a browser drops the focus of a deed whose place went away while it next draws, after this: look again then
    later(() => later(settle));
  };
  phone.addEventListener("change", turned);
  const sizes = new ResizeObserver(observe);
  sizes.observe(pane);
  // What takes the focus never stands behind the line or the tabs under it, also a link in the head itself (a fact, the
  // problem) that the line covers. Not the head's deeds: while the line shows they are out of reach, and a focus there
  // is an overlay giving it back on its way out, which `settle` hands on to the line. `scroll-padding-top` (v2.css) says so to a browser that keeps it when it scrolls to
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
  // the focus came back from an overlay to its deed, or went elsewhere: the change that waited follows, once the
  // overlay has seen its focus arrive (it checks at once, and looks elsewhere if the focus already moved on)
  const arrived = (event: FocusEvent) => {
    const target = event.target;
    if (target instanceof HTMLElement && twinOf(target)) holder = target;
    else if (!(target instanceof Element && target.closest(overlays))) holder = undefined;
    queueMicrotask(() => {
      if (!stopped) settle();
    });
  };
  // a press elsewhere (on the page itself, which takes no focus event) lets the deed go
  const pressed = (event: PointerEvent) => {
    const target = event.target;
    if (holder && target instanceof Node && !holder.contains(target) && !(target instanceof Element && target.closest(overlays)))
      holder = undefined;
  };
  document.addEventListener("focusin", arrived);
  document.addEventListener("pointerdown", pressed, true);
  pane.setAttribute("data-head-watched", "");
  return () => {
    stopped = true;
    for (const frame of frames) cancelAnimationFrame(frame);
    frames.clear();
    scroll.removeEventListener("focusin", reveal);
    document.removeEventListener("focusin", arrived);
    document.removeEventListener("pointerdown", pressed, true);
    phone.removeEventListener("change", turned);
    observer?.disconnect();
    changes.disconnect();
    sizes.disconnect();
    hold(null);
    watched.delete(pane);
    pane.removeAttribute("data-head-rolled");
    pane.removeAttribute("data-head-watched");
    pane.removeAttribute("data-head-held");
    if (line) line.inert = true;
    const end = head?.querySelector<HTMLElement>(":scope > .k2-ohead-top > .k2-ohead-end");
    if (end) end.inert = false;
    const back = pane.querySelector<HTMLElement>(":scope > .k2-pane-back");
    if (back) back.inert = false;
    head = null;
    line = null;
    holder = undefined;
  };
};
