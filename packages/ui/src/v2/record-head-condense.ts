/**
 * A record's head that condenses (`RecordHead condense`): the head of a pane whose columns scroll under it, not with it
 * (a `Pane.Split` in the pane, such as a record's document beside its facts). Once a column of the pane has scrolled
 * past `ENTER`, the head stands in one line (`data-condensed`, v2.css): its quiet line, facts, way, problem and note leave,
 * its brief comes beside the name, and its deeds other than the primary go into its "…" (`data-k2-fold-all`,
 * fold-measure.ts). It turns full again only below `LEAVE`, so it never flickers.
 *
 * The column keeps its scroll. A smaller head gives the columns more room, so a column's end comes nearer: the head
 * condenses only where the column then still stands past `ENTER` within its scroll, so nothing is cut back (no jump)
 * and the head never turns full again by itself, also on the phone, where the head gives up the most.
 *
 * The layout changes in one frame; what moves is drawn with `transform` and `opacity` alone (no layout is animated):
 * where a person scrolled, the content under the head starts where it stood and glides to its new place, and the
 * head's tint over the room it gives up shrinks with it, so no gap opens. A scroll the page made (a restored position,
 * `scrollIntoView`) and a person who asks for less motion get the new state at once. The server draws the full head,
 * and the browser keeps it until a column scrolls.
 */

/** Past this scroll the head condenses (the mockup: "ab etwa 200 px Rollen"). */
const ENTER = 200;
/** Below this scroll it turns full again. */
const LEAVE = 120;
/** A scroll this soon after a person's own input in the pane is theirs (a fling glides on after the finger). */
const OWN = 1000;
const MOTION = { duration: 220, easing: "ease" };
/** The parts that leave the one line. */
const leaving =
  ":scope > :is(.k2-ohead-facts, .k2-ohead-under, .k2-ohead-problem, .k2-ohead-note), :scope > .k2-ohead-top > .k2-ohead-name > .k2-ohead-meta";
const inputs = ["wheel", "touchstart", "touchmove", "keydown", "pointerdown"] as const;

export const watchCondense = (head: HTMLElement): (() => void) => {
  const slot = head.parentElement;
  const pane = slot?.closest<HTMLElement>(".k2-pane");
  const top = head.querySelector<HTMLElement>(":scope > .k2-ohead-top");
  if (!slot || !pane || !top) return () => {};
  const brief = top.querySelector<HTMLElement>(":scope > .k2-ohead-brief");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let on = false;
  /** What the head gives up in one line at its width now; measured again at a new width. */
  let gives: number | undefined;
  let input = Number.NEGATIVE_INFINITY;
  let touching = false;

  /** Lays the head out in its one line and back before the browser paints: what it gives up is what a column gains. */
  const measure = () => {
    const full = head.offsetHeight;
    head.setAttribute("data-k2-condense-measuring", "");
    const line = head.offsetHeight;
    head.removeAttribute("data-k2-condense-measuring");
    return full - line;
  };

  /** What stands under the head in its pane: it moves as one with the head's bottom edge. */
  const under = () =>
    [...pane.children].filter(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && (slot.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    );

  const set = (next: boolean, glide: boolean) => {
    if (next === on) return;
    on = next;
    const before = head.getBoundingClientRect();
    const row = top.getBoundingClientRect().top;
    // on the phone the primary's twin leaves the line where the floating button stands for it (v2.css)
    head.toggleAttribute("data-k2-floating", next && head.closest(".k2-ws")?.querySelector(":scope > .k2-fab") != null);
    head.toggleAttribute("data-condensed", next);
    top.toggleAttribute("data-k2-fold-all", next);
    if (!glide || still.matches) return;
    const after = head.getBoundingClientRect();
    const shift = before.height - after.height;
    for (const part of under()) part.animate([{ transform: `translateY(${shift}px)` }, { transform: "none" }], MOTION);
    const rowShift = row - top.getBoundingClientRect().top;
    if (rowShift !== 0) top.animate([{ transform: `translateY(${rowShift}px)` }, { transform: "none" }], MOTION);
    if (brief && next) brief.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOTION, duration: 160 });
    if (shift <= 0) return;
    // the head's tint over the room it gave up, shrinking with the content's edge (unseen to assistive technology)
    const cover = document.createElement("div");
    cover.className = "k2-ohead-cover";
    cover.setAttribute("aria-hidden", "true");
    cover.style.height = `${shift}px`;
    head.append(cover);
    const motion = cover.animate([{ transform: "scaleY(1)" }, { transform: "scaleY(0)" }], MOTION);
    const done = () => cover.remove();
    motion.addEventListener("finish", done);
    motion.addEventListener("cancel", done);
  };

  /** The state a column's scroll asks for; `glide` where the person scrolled it. */
  const follow = (column: HTMLElement, glide: boolean) => {
    // a head that gives way to the rows of a table on its own (pane-head-shrink.ts, pane-head-away.ts) stays its own
    if (pane.hasAttribute("data-head-shrinks") || pane.hasAttribute("data-head-away")) return;
    const at = column.scrollTop;
    if (on) {
      if (at < LEAVE) set(false, glide);
      return;
    }
    if (at <= ENTER) return;
    // a link of a part that leaves keeps the focus where it is: the head waits until the focus moves on
    const focused = document.activeElement;
    if (focused && [...head.querySelectorAll(leaving)].some((part) => part.contains(focused))) return;
    gives ??= measure();
    // the column gains what the head gives up: it still stands past ENTER, and as far as it stands now
    const end = column.scrollHeight - column.clientHeight - gives;
    if (end > ENTER && at <= end) set(true, glide);
  };
  const columns = () =>
    [...pane.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")].filter((column) => column.scrollHeight > column.clientHeight);

  const scrolled = (event: Event) => {
    const column = event.target;
    if (!(column instanceof HTMLElement) || !column.matches(".k2-pane > .k2-scroll") || !pane.contains(column)) return;
    follow(column, touching || performance.now() - input < OWN);
  };
  const touched = (event: Event) => {
    input = performance.now();
    if (event.type === "touchstart") touching = true;
  };
  const released = () => {
    touching = false;
    input = performance.now();
  };
  pane.addEventListener("scroll", scrolled, { capture: true, passive: true });
  for (const type of inputs) pane.addEventListener(type, touched, { capture: true, passive: true });
  pane.addEventListener("touchend", released, { capture: true, passive: true });
  pane.addEventListener("touchcancel", released, { capture: true, passive: true });
  // a column that already stands past ENTER (a restored scroll) condenses the head at once
  for (const column of columns()) follow(column, false);

  // a new width lays the head out anew (facts wrap, a name takes two lines on the phone)
  let width = head.clientWidth;
  const sizes = new ResizeObserver(() => {
    if (head.clientWidth === width) return;
    width = head.clientWidth;
    gives = undefined;
  });
  sizes.observe(head);

  return () => {
    pane.removeEventListener("scroll", scrolled, { capture: true });
    for (const type of inputs) pane.removeEventListener(type, touched, { capture: true });
    pane.removeEventListener("touchend", released, { capture: true });
    pane.removeEventListener("touchcancel", released, { capture: true });
    sizes.disconnect();
    set(false, false);
  };
};
