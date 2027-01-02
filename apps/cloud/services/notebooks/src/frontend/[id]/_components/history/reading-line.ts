/**
 * The line a person reads, in two views of the same note: the editor (or its first picture, or Book) below the history,
 * and the version the history draws. The views have different elements, so the line is found again by its words.
 */
export type ReadingLine = {
  /** Words at the top of the view, without signs: Markdown's marks stand in one view and not in the other. */
  words: string;
  /** Where in the note they stand, from 0 to 1, to tell equal lines apart. */
  at: number;
  /** Their distance from the top of the view. */
  top: number;
};

const LINES = "h1, h2, h3, h4, h5, h6, p, li, tr, pre, dt, dd, figcaption";
const SIGN = /[\p{L}\p{N}]/u;
const plain = (text: string) =>
  [...text]
    .filter((sign) => SIGN.test(sign))
    .join("")
    .toLowerCase();
/** Lines to try from the top of the view: an empty line or a picture has no words. */
const TRIED = 12;
const EDGE = 30;

/** Reads the line at the top of the note's own view; null at its very top, or without any words in view. */
export const readLine = (view: Element): ReadingLine | null => {
  const scroller = view.querySelector<HTMLElement>(".k2b-scroll-area, .notebook-book-main");
  if (!scroller || scroller.scrollTop <= 0) return null;
  const box = scroller.getBoundingClientRect();
  const content = view.querySelector(".cm-content, .notebook-note-preview__content, .notebook-book-content");
  const rows = [...(content?.querySelectorAll(`.cm-line, .notebook-note-preview__line, .k2b-ste-table tr, [role="row"], ${LINES}`) ?? [])];
  const visible = rows.filter((row) => {
    const { top, bottom, height } = row.getBoundingClientRect();
    return height > 0 && bottom > box.top + EDGE && top < box.bottom;
  });
  for (const row of visible.slice(0, TRIED)) {
    const words = plain(row.textContent ?? "");
    if (!words) continue;
    const { top } = row.getBoundingClientRect();
    return { words, top: top - box.top, at: (scroller.scrollTop + top - box.top) / Math.max(1, scroller.scrollHeight) };
  }
  return null;
};

/** The place of a character of `element`, counted in letters and digits. */
const topOf = (element: Element, start: number): number => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let left = start;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (let index = 0; index < text.length; index++) {
      if (!SIGN.test(text[index]!)) continue;
      if (left-- > 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      return range.getBoundingClientRect().top;
    }
  }
  return element.getBoundingClientRect().top;
};

/** Finds the line in a drawn version: the element that holds its words, and how far into it they begin. */
export const findLine = (article: HTMLElement, line: ReadingLine): { element: Element; into: number } | null => {
  const box = article.getBoundingClientRect();
  let best: { element: Element; start: number; off: number } | undefined;
  for (const element of article.querySelectorAll(LINES)) {
    if (element.closest(".nb-head")) continue;
    const words = plain(element.textContent ?? "");
    const start = words.indexOf(line.words);
    if (start < 0) continue;
    const off = Math.abs((element.getBoundingClientRect().top - box.top) / Math.max(1, box.height) - line.at);
    // An entry inside another one, or a paragraph inside an entry, is the closer place.
    if (!best || off < best.off - 0.001 || best.element.contains(element)) best = { element, start, off };
  }
  return best ? { element: best.element, into: topOf(best.element, best.start) - best.element.getBoundingClientRect().top } : null;
};
