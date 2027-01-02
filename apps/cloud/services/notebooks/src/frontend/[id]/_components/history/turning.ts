import { pageMoves } from "@k2b/editor/markdown/lib/page-moves";
import { type Changes, type Drawing, type Kept, patchParts } from "./drawing";

const TURN_MS = 220;
const EASE = "cubic-bezier(.2, .8, .2, 1)";
/** Two versions within this time are leafed through: nothing fades or glides then. */
const LEAFING_MS = 160;
/** A part further away than this does not glide to its new place. */
const GLIDE_MAX = 1400;
/** A line counts as the first visible one while this much of it shows. */
const EDGE = 30;
/** How long pictures and diagrams may take to get their height while the first visible line keeps its place. */
const SETTLING_MS = 5000;
/** Lists and tables are longer than a screen: the line to hold on to is one of their rows. */
const ROWS = "ul, ol, table, thead, tbody, .md-table-wrap, .notebook-book-query";

const visibleParts = (article: HTMLElement, top: number, bottom: number): { element: Element; top: number }[] => {
  const found: { element: Element; top: number }[] = [];
  const read = (parent: Element) => {
    const { children } = parent;
    // The first child that reaches into the view, without reading the place of each one above it.
    let low = 0;
    let high = children.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (children[middle]!.getBoundingClientRect().bottom > top) high = middle;
      else low = middle + 1;
    }
    for (let index = low; index < children.length; index++) {
      const element = children[index]!;
      const box = element.getBoundingClientRect();
      if (box.top >= bottom) return;
      if (element.matches(ROWS) && box.top < top) read(element);
      found.push({ element, top: box.top });
    }
  };
  read(article);
  return found;
};

/** Leads the page of a note from version to version. `redraw` tells of new parts, whose diagrams and charts are still to be drawn. */
export const createTurning = (options: { article: HTMLElement; scroller: HTMLElement; redraw: () => void }) => {
  const { article, scroller } = options;
  const moves = pageMoves(scroller);
  const kept: Kept = new Map();
  let last = Number.NEGATIVE_INFINITY;
  let stopHolding = () => {};
  const edge = () => scroller.getBoundingClientRect();
  const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Keeps `element` at its place in the view while what stands above it gets its height. The person's own scroll ends it. */
  const hold = (element: Element, top: number) => {
    stopHolding();
    const place = () => {
      const moved = element.getBoundingClientRect().top - edge().top - top;
      if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
      moves.placed();
    };
    place();
    const sizes = new ResizeObserver(() => {
      if (element.isConnected && moves.still()) place();
      else stopHolding();
    });
    const timer = setTimeout(() => stopHolding(), SETTLING_MS);
    stopHolding = () => {
      clearTimeout(timer);
      sizes.disconnect();
      stopHolding = () => {};
    };
    sizes.observe(article);
  };

  /** What a person would call a change: the line of the person and the time differs in every version. */
  const seen = ({ added, closed }: Changes): Element[] =>
    [...added, ...closed]
      .filter((element) => !element.closest(".nb-head, .nb-look"))
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

  return {
    hold,
    stop: () => stopHolding(),
    /** Pictures of another look, such as the dark one, do not come back. */
    forget: () => kept.clear(),
    turn: (from: Drawing, to: Drawing): void => {
      const now = performance.now();
      const quiet = now - last < LEAFING_MS || still();
      last = now;
      const view = edge();
      const atTop = scroller.scrollTop <= 0;
      const before = visibleParts(article, view.top, view.bottom);
      stopHolding();
      const changes = patchParts(article, from, to, kept);
      if (changes.added.length > 0) options.redraw();

      const anchor = atTop
        ? undefined
        : before.find(({ element, top }) => element.isConnected && top + element.getBoundingClientRect().height > view.top + EDGE);
      if (anchor) hold(anchor.element, anchor.top - view.top);
      const changed = seen(changes);
      const inView = ({ top, bottom }: DOMRect) => bottom > view.top + 40 && top < view.bottom - 60;
      if (changed.length > 0 && !changed.some((element) => inView(element.getBoundingClientRect()))) {
        const [first] = changed;
        if (first!.tagName === "H1") {
          scroller.scrollTop = 0;
          moves.placed();
        } else hold(first!, view.height * 0.3);
      }
      if (quiet) return;
      // Read all places first, so that the animations cost one layout.
      const glides = before.flatMap(({ element, top }) => {
        if (!element.isConnected || element.parentElement !== article) return [];
        const by = top - element.getBoundingClientRect().top;
        return Math.abs(by) > 1 && Math.abs(by) < GLIDE_MAX ? [{ element, by }] : [];
      });
      const fades = changes.added.filter((element) => !element.closest(".nb-head, .nb-look") && inView(element.getBoundingClientRect()));
      for (const { element, by } of glides)
        element.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: TURN_MS, easing: EASE });
      for (const element of fades) element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TURN_MS, easing: "ease-out" });
    },
  };
};
