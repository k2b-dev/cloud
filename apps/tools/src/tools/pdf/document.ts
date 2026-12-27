import type { PdfPageInfo } from "@k2b/stdlib/pdf";

/** What the page holds about the pages of the new PDF. Nothing here draws. */

export type Turn = 0 | 90 | 180 | 270;

/** One page of the new PDF: a page of the open file and how far it is turned from how it lies there. */
export type PageRef = { key: string; page: number; turn: Turn };

/** The pages of the new PDF in their order. */
export type Layout = readonly PageRef[];

export const turned = (turn: number, by: number): Turn => ((((turn + by) % 360) + 360) % 360) as Turn;

/** The pages as the file has them. `id` tells the keys of one opened file from those of the next. */
export const pagesOf = (id: string, pages: readonly PdfPageInfo[]): Layout =>
  pages.map(({ number }) => ({ key: `${id}:${number}`, page: number, turn: 0 }));

/**
 * Puts the chosen pages together before the page that stands at `index` now (the length: at the end). They keep their
 * order. The same layout comes back when nothing moves.
 */
export const movePages = (layout: Layout, keys: ReadonlySet<string>, index: number): Layout => {
  const chosen = layout.filter((page) => keys.has(page.key));
  const rest = layout.filter((page) => !keys.has(page.key));
  const before = layout.slice(0, Math.max(0, index)).filter((page) => !keys.has(page.key)).length;
  const pages = [...rest.slice(0, before), ...chosen, ...rest.slice(before)];
  return pages.every((page, at) => page === layout[at]) ? layout : pages;
};

export type Step = "earlier" | "later" | "start" | "end";

/** One step for the keyboard and the buttons. Chosen pages that stand apart come together on the way. */
export const stepPages = (layout: Layout, keys: ReadonlySet<string>, step: Step): Layout => {
  const at = layout.flatMap((page, index) => (keys.has(page.key) ? [index] : []));
  if (at.length === 0) return layout;
  const index = {
    start: 0,
    end: layout.length,
    earlier: at[0]! - 1,
    later: at.at(-1)! + 2,
  }[step];
  return movePages(layout, keys, Math.min(index, layout.length));
};

export const rotatePages = (layout: Layout, keys: ReadonlySet<string>, by: 90 | -90): Layout =>
  layout.map((page) => (keys.has(page.key) ? { ...page, turn: turned(page.turn, by) } : page));

/** How often a step can be taken back. */
export const UNDO_STEPS = 100;

export type History = { now: Layout; before: readonly Layout[] };

/** The history of a file that was just opened: there is nothing to take back. */
export const startWith = (now: Layout): History => ({ now, before: [] });

/** A step that changed nothing is none. */
export const step = (history: History, next: Layout): History =>
  next === history.now ? history : { now: next, before: [...history.before.slice(1 - UNDO_STEPS), history.now] };

export const undo = (history: History): History =>
  history.before.length === 0 ? history : { now: history.before.at(-1)!, before: history.before.slice(0, -1) };

/** A name the new file can have: it ends in .pdf and is no path. */
export const validName = (name: string) => /^[^/\\]+\.pdf$/i.test(name.trim()) && name.trim().toLowerCase() !== ".pdf";

export const suggestedName = (first: string, suffix: string) => `${first.replace(/\.pdf$/i, "")}-${suffix}.pdf`;
