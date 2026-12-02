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
 * Keeps the text at the top of Book's scroll port in place whenever the article's width changes: the workspace hides
 * or shows its sidebar (its button or Mod+Alt+S), a grip moves, the window narrows. The position is read after each
 * scroll; a new width puts it back in the same frame, after layout and before paint. Returns the stop.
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

/** What a person does to move the text, whatever the browser does with it (a scrollbar is pressed, a link is followed). */
const READER_INTENT = ["wheel", "touchmove", "pointerdown", "keydown", "hashchange", "popstate"] as const;

/** How long the port takes no anchoring: the swap period of CSS's `font-display: fallback`. */
const FONT_WAIT_MS = 3000;

/**
 * Puts a saved position back. It counts in the page's own fonts: where they arrive after it, the text above rewraps,
 * and the browser's scroll anchoring would hold on to the fallback font's line and move the port, a little further with
 * every reload. So the port takes no anchoring until the fonts are there and their layout is done, at most for three
 * seconds. Plex swaps in later too (`font-display: swap`): then the position is put back once more, unless the reader
 * acted (wheel, touch, keys, a press, a followed heading), the port moved further than the text changed, or the article
 * changed meanwhile. Returns the stop, which gives the anchoring back at once and forgets the position.
 */
export const restoreBookPosition = (scroller: HTMLElement, saved: { left: number; top: number }): (() => void) => {
  const loading = document.fonts?.status === "loading";
  if (loading) scroller.style.setProperty("overflow-anchor", "none");
  scroller.scrollTo(saved.left, saved.top);
  if (!loading) return () => {};
  const top = scroller.scrollTop;
  let frame = 0;
  let over = false;
  let late = false;
  let own = true;
  let height = 0;
  let at = top;
  const stop = () => {
    over = true;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    scroller.removeEventListener("scroll", onScroll);
    window.removeEventListener(BOOK_CONTENT_EVENT, lose);
    for (const type of READER_INTENT) window.removeEventListener(type, lose, { capture: true });
    scroller.style.removeProperty("overflow-anchor");
  };
  // the position is no longer the one put back: another article, or the reader moved on
  const lose = () => {
    if (late) stop();
    else own = false;
  };
  // a scroll without such an act (a screen reader, the browser's search): the anchoring moves the port by no more than
  // the text's height changed
  const onScroll = () => {
    const next = scroller.scrollHeight;
    if (Math.abs(scroller.scrollTop - at) > Math.abs(next - height) + 1) stop();
    height = next;
    at = scroller.scrollTop;
  };
  const timer = setTimeout(() => {
    scroller.style.removeProperty("overflow-anchor");
    if (!own || scroller.scrollTop !== top) return stop();
    late = true;
    height = scroller.scrollHeight;
    scroller.addEventListener("scroll", onScroll, { passive: true });
  }, FONT_WAIT_MS);
  window.addEventListener(BOOK_CONTENT_EVENT, lose);
  for (const type of READER_INTENT) window.addEventListener(type, lose, { capture: true, passive: true });
  void document.fonts.ready.then(() => {
    if (over) return;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        stop();
        if (late) scroller.scrollTop = top;
      });
    });
  });
  return stop;
};
