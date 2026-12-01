import type { Locator } from "playwright";

/**
 * How many of the elements a locator matches a person sees: drawn with a box and not `visibility: hidden`, as
 * Playwright decides visibility. A component may keep parts it does not draw at this width or height (a table's phone
 * rows beside its table, a month cell's rows for other heights); a raw `count()` counts those too.
 */
export const visibleCount = (locator: Locator): Promise<number> => locator.filter({ visible: true }).count();

/** The text of each element a locator matches that a person sees, in document order. */
export const visibleTexts = (locator: Locator): Promise<string[]> => locator.filter({ visible: true }).allInnerTexts();
