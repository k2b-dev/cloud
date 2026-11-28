/**
 * The numbers of a v2 window that a part needs without the window itself (`virtual.ts`): a sidebar draws the first
 * window of a long group with them before the window's module has loaded, so the page pays for it only where a group
 * is long.
 */

/** How many items the server renders, and how long a list may be to stay whole as the server sent it. */
export const SERVER_ROWS = 40;

/** The height an item is taken to have before any is measured, in px. */
export const FIRST_ESTIMATE = 40;
