import { pageMoves } from "@k2b/editor/markdown/lib/page-moves";
import { BOOK_CONTENT_EVENT } from "./book-state";

type Anchor = { element: Element; within: number; offset: number };

/** A child that stacks as a block; inline content wraps with its block and never anchors on its own. */
const isBlock = (child: Element) => {
  const display = getComputedStyle(child).display;
  return display !== "none" && display !== "contents" && !display.startsWith("inline");
};

/**
 * The innermost block at the port's top edge, such as a paragraph or a list
 * item, and the share of it scrolled out above the edge. A block that starts
 * below the edge, after a margin, keeps its distance instead.
 */
const readingAnchor = (article: HTMLElement, portTop: number): Anchor | null => {
  // Nothing above the port's top edge can move while the article starts below it.
  if (article.getBoundingClientRect().top >= portTop) return null;
  let element: Element = article;
  for (;;) {
    // Its box first, its style only then: a long note reads the style of the children at the edge, not of all.
    const next = Array.from(element.children).find((child) => child.getBoundingClientRect().bottom > portTop && isBlock(child));
    if (!next) break;
    element = next;
    const { top } = next.getBoundingClientRect();
    if (top >= portTop) return { element, within: 0, offset: top - portTop };
  }
  const { top, height } = element.getBoundingClientRect();
  return { element, within: (portTop - top) / Math.max(1, height), offset: 0 };
};

/**
 * Showing or hiding the navigation can narrow or widen Book view's article
 * and rewrap its text. Call this before the navigation changes and the
 * returned function right after it, before the next paint: the text at the
 * top of the scroll port stays there. The browser's own scroll anchoring
 * keeps only the block's top in place, so inside a long paragraph or list
 * item the reader's text would still move by several lines.
 *
 * The share of the block is kept rather than one exact line: rewrapped lines
 * hold different words, so a line anchor would drift with every toggle, while
 * the share returns to the same position once the navigation is back.
 */
export const keepBookReadingPosition = (article: HTMLElement, scroller: HTMLElement): (() => void) => {
  const anchor = readingAnchor(article, scroller.getBoundingClientRect().top);
  if (!anchor) return () => {};
  return () => {
    // the article moved on to another note meanwhile
    if (!anchor.element.isConnected) return;
    const { top, height } = anchor.element.getBoundingClientRect();
    const delta = top + anchor.within * height - anchor.offset - scroller.getBoundingClientRect().top;
    if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
  };
};

/**
 * Keeps the text at the top of Book's scroll port in place whenever the article's width changes: a grip moves, the
 * window narrows. The position is read after each scroll; a new width puts it back in the same frame, after layout and
 * before paint. Returns the stop.
 */
export const followBookReadingPosition = (article: HTMLElement, scroller: HTMLElement): (() => void) => {
  let restore = keepBookReadingPosition(article, scroller);
  let width = article.getBoundingClientRect().width;
  let frame = 0;
  // Whoever sees a new width first puts the text back from the position read before it: a layout forced right after
  // the change lets the browser's scroll anchoring move the port, and its scroll can arrive before the observer does.
  const read = () => {
    frame = 0;
    const next = article.getBoundingClientRect().width;
    // a note that loads or a diagram that renders changes the height only
    if (Math.abs(next - width) >= 1) {
      width = next;
      restore();
    }
    restore = keepBookReadingPosition(article, scroller);
  };
  const onScroll = () => {
    frame ||= requestAnimationFrame(read);
  };
  const sizes = new ResizeObserver(() => {
    if (Math.abs(article.getBoundingClientRect().width - width) < 1) return;
    cancelAnimationFrame(frame);
    read();
  });
  sizes.observe(article);
  // A live change replaces the article's blocks, and with them the one the position was read from: read it again once
  // the controller has put the scroll back.
  window.addEventListener(BOOK_CONTENT_EVENT, onScroll);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  // Fonts that arrive late move the text without a scroll (the reload puts the position back before them): read again.
  let stopped = false;
  void document.fonts?.ready.then(() => {
    if (!stopped) onScroll();
  });
  return () => {
    stopped = true;
    sizes.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener(BOOK_CONTENT_EVENT, onScroll);
    scroller.removeEventListener("scroll", onScroll);
  };
};

/** What a block says, to know it again in a page drawn anew. */
const says = (block: Element) => `${block.tagName} ${block.textContent}`;

/**
 * Where the block at `index` of `before` stands among the blocks of `now`: counted from the start as long as nothing
 * changed before it, from the end as long as nothing changed after it. Between two changes it is the nearest block with
 * the same words; one that has other words now, or is gone, follows the block that stood before it.
 */
const placeAmong = (before: readonly string[], index: number, now: readonly string[]): number => {
  const shorter = Math.min(before.length, now.length);
  let start = 0;
  while (start < shorter && before[start] === now[start]) start++;
  if (index < start) return index;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === now[now.length - 1 - end]) end++;
  if (before.length - index <= end) return now.length - (before.length - index);
  for (let above = 0; index - above >= start; above++) {
    const words = before[index - above];
    const wanted = index - above;
    let nearest: number | undefined;
    for (let at = start; at < now.length - end; at++)
      if (now[at] === words && (nearest === undefined || Math.abs(at - wanted) < Math.abs(nearest - wanted))) nearest = at;
    if (nearest !== undefined) return Math.min(nearest + above, now.length - 1);
  }
  return Math.min(start, now.length - 1);
};

/** How long the diagrams and charts above the text may take to be drawn into a new page. */
const SETTLING_MS = 3000;

/**
 * A live change replaces the article's blocks. Call this before it: the returned function, called right after it and
 * before the next paint, finds the block at the top edge again and puts it where it stood. It stays there while the
 * diagrams above it are drawn anew, until the person moves the page; the function returns the stop for that. Null while
 * the head of the note stands at the top edge or the person moves the page: then nothing is moved.
 */
export const keepBookRow = (article: HTMLElement, scroller: HTMLElement): (() => () => void) | null => {
  const moves = pageMoves(scroller);
  const edge = () => scroller.getBoundingClientRect().top;
  const anchor = readingAnchor(article, edge());
  if (!anchor || anchor.element === article || anchor.element.closest(".nb-head") || moves.moving()) return null;
  const path: { tag: string; top: number; blocks: string[]; index: number }[] = [];
  for (let block = anchor.element; block !== article; block = block.parentElement!) {
    const blocks = [...block.parentElement!.children];
    path.unshift({
      tag: block.tagName,
      top: block.getBoundingClientRect().top - edge(),
      blocks: blocks.map(says),
      index: blocks.indexOf(block),
    });
  }
  return () => {
    let row: { element: Element; top: number } | undefined;
    for (const { tag, top, blocks, index } of path) {
      const now = [...(row?.element ?? article).children];
      const element = now[placeAmong(blocks, index, now.map(says))];
      if (!element) break;
      row = { element, top };
      // Something else stands there now: nothing inside it is the same.
      if (element.tagName !== tag) break;
    }
    if (!row) return () => {};
    const { element, top } = row;
    const place = () => {
      const moved = Math.round(element.getBoundingClientRect().top - edge() - top);
      if (moved) scroller.scrollTop += moved;
      moves.placed();
    };
    place();
    const settling = new ResizeObserver(() => {
      if (element.isConnected && moves.still()) place();
      else stop();
    });
    const timer = setTimeout(() => stop(), SETTLING_MS);
    const stop = () => {
      clearTimeout(timer);
      settling.disconnect();
    };
    settling.observe(article);
    return stop;
  };
};

/** How long a saved position waits for the page's fonts: the swap period of CSS's `font-display: fallback`. */
const FONT_WAIT_MS = 3000;

/**
 * Puts a saved position back. It counts in the page's own fonts: where they arrive after it, the text above rewraps,
 * and the browser's scroll anchoring would hold on to the fallback font's line and move the port, a little further with
 * every reload. So the port takes no anchoring while it waits for them, and once their layout is done the position is
 * put back (a fallback font's page may have been too short for it). Any scroll away from it ends the wait, and so do
 * three seconds: anchoring is back for good then, and a font that arrives later may move the text by a few pixels.
 * Returns the stop.
 */
export const restoreBookPosition = (scroller: HTMLElement, saved: { left: number; top: number }): (() => void) => {
  const loading = document.fonts?.status === "loading";
  if (loading) scroller.style.setProperty("overflow-anchor", "none");
  scroller.scrollTo(saved.left, saved.top);
  if (!loading) return () => {};
  const restored = scroller.scrollTop;
  let frame = 0;
  let over = false;
  const stop = () => {
    over = true;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    scroller.removeEventListener("scroll", onScroll);
    window.removeEventListener(BOOK_CONTENT_EVENT, stop);
    scroller.style.removeProperty("overflow-anchor");
  };
  const onScroll = () => {
    if (Math.abs(scroller.scrollTop - restored) > 1) stop();
  };
  const timer = setTimeout(stop, FONT_WAIT_MS);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  // another note, or a live change that put its own scroll back
  window.addEventListener(BOOK_CONTENT_EVENT, stop);
  void document.fonts.ready.then(() => {
    if (over) return;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        // a scroll whose event is still to come counts as well
        onScroll();
        if (over) return;
        scroller.scrollTo(saved.left, saved.top);
        stop();
      });
    });
  });
  return stop;
};
