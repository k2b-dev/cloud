import type { PdfPageInfo } from "@k2b/stdlib/pdf";

/** What the page holds about the files a person opened and the pages of the new PDF. Nothing here draws. */

export type Turn = 0 | 90 | 180 | 270;

/** An opened file. `form` says it has form fields, so `append` only takes it as the first file. */
export type Source = { id: string; name: string; size: number; pages: readonly PdfPageInfo[]; form: boolean };

/** One page of the new PDF: a page of a file and how far it is turned from how it lies in that file. */
export type PageRef = { key: string; source: string; page: number; turn: Turn };

/** `sources` is the order in which the files are put together; the first one is the base of the result. */
export type Layout = { sources: readonly string[]; pages: readonly PageRef[] };

export const emptyLayout: Layout = { sources: [], pages: [] };

export const turned = (turn: number, by: number): Turn => ((((turn + by) % 360) + 360) % 360) as Turn;

/** The pages of a file come at the end; a file that has to be the first one comes at the start. */
export const addSource = (layout: Layout, source: Source, first = false): Layout => {
  const pages = source.pages.map((page) => ({ key: `${source.id}:${page.number}`, source: source.id, page: page.number, turn: 0 as Turn }));
  return first
    ? { sources: [source.id, ...layout.sources], pages: [...pages, ...layout.pages] }
    : { sources: [...layout.sources, source.id], pages: [...layout.pages, ...pages] };
};

// ---- files with form fields ----
// A file with form fields can only be the first one. What the page says about such files follows from the files of the
// new PDF and the held ones as they stand, so it holds after every change, also after a step back.

/** A file that cannot simply follow the others: it is held until it can stand first. */
export const mustWait = (arranged: readonly Source[], file: Source) => file.form && arranged.length > 0;

/**
 * The held files that are not in the new PDF. While `blocker`, a file with form fields, is in it, none of them can be
 * added. Without one, any of them can be put first, and `only` says that the others then cannot.
 */
export const heldForms = <File extends Source>(arranged: readonly Source[], held: readonly File[]) => {
  const waiting = held.filter((file) => !arranged.some((each) => each.id === file.id));
  const blocker = arranged.find((each) => each.form);
  return { waiting, blocker, only: !blocker && waiting.length > 1 };
};

/**
 * Puts the chosen pages together before the page that stands at `index` now (`pages.length`: at the end). They keep their
 * order. The same layout comes back when nothing moves.
 */
export const movePages = (layout: Layout, keys: ReadonlySet<string>, index: number): Layout => {
  const chosen = layout.pages.filter((page) => keys.has(page.key));
  const rest = layout.pages.filter((page) => !keys.has(page.key));
  const before = layout.pages.slice(0, Math.max(0, index)).filter((page) => !keys.has(page.key)).length;
  const pages = [...rest.slice(0, before), ...chosen, ...rest.slice(before)];
  return pages.every((page, at) => page === layout.pages[at]) ? layout : { ...layout, pages };
};

export type Step = "earlier" | "later" | "start" | "end";

/** One step for the keyboard and the buttons. Chosen pages that stand apart come together on the way. */
export const stepPages = (layout: Layout, keys: ReadonlySet<string>, step: Step): Layout => {
  const at = layout.pages.flatMap((page, index) => (keys.has(page.key) ? [index] : []));
  if (at.length === 0) return layout;
  const index = {
    start: 0,
    end: layout.pages.length,
    earlier: at[0]! - 1,
    later: at.at(-1)! + 2,
  }[step];
  return movePages(layout, keys, Math.min(index, layout.pages.length));
};

export const rotatePages = (layout: Layout, keys: ReadonlySet<string>, by: 90 | -90): Layout => ({
  ...layout,
  pages: layout.pages.map((page) => (keys.has(page.key) ? { ...page, turn: turned(page.turn, by) } : page)),
});

/** How often a step can be taken back. */
export const UNDO_STEPS = 100;

export type History = { now: Layout; before: readonly Layout[] };

export const emptyHistory: History = { now: emptyLayout, before: [] };

/** A step that changed nothing is none. */
export const step = (history: History, next: Layout): History =>
  next === history.now ? history : { now: next, before: [...history.before.slice(1 - UNDO_STEPS), history.now] };

export const undo = (history: History): History =>
  history.before.length === 0 ? history : { now: history.before.at(-1)!, before: history.before.slice(0, -1) };

/**
 * Adds a file that has been read. It belongs where the person chose it: beneath the `since` steps that they took while it
 * was being read. So a step back takes back those steps first, and the file stays.
 */
export const arrive = (history: History, source: Source, since: number): History => {
  const states = [...history.before, history.now];
  const at = Math.max(1, states.length - since);
  const all = [...states.slice(0, at), ...states.slice(at - 1).map((each) => addSource(each, source))];
  return { now: all.at(-1)!, before: all.slice(-1 - UNDO_STEPS, -1) };
};

/** What a save asks of the PDF functions: the files in their order, then the pages of the new PDF. */
export type Plan = { files: readonly string[]; pages: readonly { file: number; page: number; turn: Turn }[] };

export const planOf = (layout: Layout): Plan => ({
  files: layout.sources,
  pages: layout.pages.map((page) => ({ file: layout.sources.indexOf(page.source), page: page.page, turn: page.turn })),
});

/** A name the new file can have: it ends in .pdf and is no path. */
export const validName = (name: string) => /^[^/\\]+\.pdf$/i.test(name.trim()) && name.trim().toLowerCase() !== ".pdf";

export const suggestedName = (first: string, suffix: string) => `${first.replace(/\.pdf$/i, "")}-${suffix}.pdf`;
