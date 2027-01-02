/**
 * The columns beside a seam, as they stand in the page: for the grips of the server's markup before and after they are
 * live (attach.tsx, attach-live.tsx) and for those of `Pane.Split` (layout.tsx), so all say and move the same width.
 *
 * A column can stand in an island of its own. Its place in the row is then the island's element, which has no box, and
 * the column is the first of that element's own children that is a column and shows: what else the island draws beside
 * it (a note, a dialog) is none, and neither is a column deeper in it, such as one of a split inside the column.
 */

import type { WidthPersistence } from "./width-cookie";

/** The element `@k2b/ssr` puts around an island or a client component. */
const island = "solid-island, solid-client";
const column = ".k2-pane, .k2-ws-side";

/** What stands at a place of the row: the element itself, or what its island draws. */
const contentOf = (place: Element): Element[] => (place.matches(island) ? [...place.children] : [place]);
/** The place of a column in its row: its island's element, or the column itself. */
const placeOf = (pane: Element): Element => (pane.parentElement?.matches(island) ? pane.parentElement : pane);
/** The row a column stands in. */
export const rowOf = (pane: Element): HTMLElement | null => placeOf(pane).parentElement;
/** The boxes of a row, through its islands: their size changes the room of its columns. */
export const boxesOf = (row: Element): Element[] => [...row.children].flatMap(contentOf);

/** The column at a place of the row. */
const columnAt = (place: Element | null): HTMLElement | undefined =>
  place
    ? contentOf(place).find(
        (element): element is HTMLElement =>
          element instanceof HTMLElement && element.matches(column) && element.getClientRects().length > 0,
      )
    : undefined;
/** The column right beside a seam, before or after it; none while its island draws none or the column does not show. */
export const columnBeside = (seam: Element, side: "before" | "after"): HTMLElement | undefined =>
  columnAt(side === "before" ? seam.previousElementSibling : seam.nextElementSibling);
/** The columns of a row, one for each place that has one. */
export const columnsOf = (row: Element): HTMLElement[] => [...row.children].flatMap((place) => columnAt(place) ?? []);

/** A column after a line counts the line in its width, so its box is that much narrower; in an island, where it stands
 * first in it (v2.css, which asks the same). */
export const lineOf = (pane: Element): 0 | 1 => {
  const place = placeOf(pane);
  return contentOf(place)[0] === pane && place.previousElementSibling?.classList.contains("k2-seam") ? 1 : 0;
};
/** A column's width as its grip counts it. */
export const standing = (pane: Element): number => {
  const { width } = pane.getBoundingClientRect();
  return width && width + lineOf(pane);
};

/** A pane with a width a grip may move and no `narrow` of its own: a grip between two of them moves both (#5387). */
export const pairable = (pane: Element | null | undefined): pane is HTMLElement =>
  pane instanceof HTMLElement && pane.dataset.k2WidthDefault !== undefined && pane.style.getPropertyValue("--k2-pane-narrow") === "";

/**
 * The pane whose width a seam's grip says and moves, as `Pane.Split` chooses it: the first of two panes with widths at
 * the seam, else the pane after it with a width, else the one before. None where there is nothing to move: no column
 * on one side yet, or a fixed one that cannot give way.
 */
export const seamPane = (seam: Element): HTMLElement | undefined => {
  const before = columnBeside(seam, "before");
  const after = columnBeside(seam, "after");
  if (pairable(before) && pairable(after)) return before;
  const fixed = (pane: HTMLElement) => pane.matches("[data-width]:not([data-k2-width-default])");
  if (!after || (before ? fixed(before) : seam.previousElementSibling?.matches(island))) return undefined;
  const pane = after.matches("[data-width]") ? after : before;
  return pane?.matches(".k2-pane[data-k2-width-default]") ? pane : undefined;
};

// ── The width of a place ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where the page keeps a column's width, if it does (`Pane.Split` `persist`): the cookie's key, the slot, the most, and
 * the widths the server's page was made with.
 */
export const keptAt = (pane: HTMLElement): (WidthPersistence & { index: number }) | undefined => {
  // the server writes it on its own pane; one that an island draws has only its slot, and the split says the rest
  const own = pane.dataset.k2WidthKey === undefined ? rowOf(pane)?.dataset : pane.dataset;
  const key = own?.k2WidthKey;
  const index = pane.dataset.k2WidthIndex;
  if (key === undefined || index === undefined) return undefined;
  return { key, index: Number(index), max: Number(own?.k2WidthMax), widths: JSON.parse(own?.k2Widths ?? "[]") };
};

const resizeKey = Symbol.for("k2b.ui.v2.resizePane");

/**
 * Gives a column of the server's page the width a grip moved it to; `undefined`: its default again. Where an island
 * draws the column, the width belongs to its place, the island's element, and every column drawn there later stands at
 * it (`standAtPlace`), also one the island draws for the first time, in place of the server's.
 */
export const moveTo = (pane: HTMLElement, px: number | undefined): void => {
  const place = placeOf(pane);
  if (place instanceof HTMLElement && place !== pane) place.dataset.k2PaneW = px === undefined ? "" : String(px);
  // a column that is alive takes it through its own state
  const resize: unknown = Reflect.get(pane, resizeKey);
  if (typeof resize === "function") resize(px);
  else pane.style.setProperty("--k2-pane-w", `${px ?? pane.dataset.k2WidthDefault}px`);
};

/**
 * A pane that an island draws in a split of the server's page, which does not know it: it takes the width of its place
 * before the browser paints. `kept`: the width from another visit, which counts until a grip gave the place one.
 */
export const standAtPlace = (pane: HTMLElement, resize: (px: number | undefined) => void, kept: () => number | undefined): void => {
  const place = placeOf(pane);
  if (!(place instanceof HTMLElement) || place === pane || !place.parentElement?.matches(".k2-split")) return;
  Reflect.set(pane, resizeKey, resize);
  const first = columnAt(place) ?? contentOf(place).find((element) => element.matches(column));
  if (first !== pane) return;
  const given = place.dataset.k2PaneW;
  const px = given === undefined ? kept() : given === "" ? undefined : Number(given);
  if (px !== undefined) resize(px);
};
