/**
 * The block kinds a reader of capability views draws. Whoever calls a capability names its level; an app that answers a
 * caller of a lower level sends the newer blocks as `Text` (`blocks/view-level.ts`), so an older Core never meets a kind
 * it does not know. Level 1 is every release before the header existed. A new kind raises the level, and so does a new
 * kind of field in a form: a form with one then reaches an older reader as text, never with the field missing.
 */
export const CAPABILITY_VIEW_LEVEL = 3;
export const CAPABILITY_VIEW_LEVEL_HEADER = "x-cloud-view-level";

/** The level a caller names, at most this release's own; 1 without a usable header. */
export const capabilityViewLevel = (headers: Headers): number => {
  const level = Number(headers.get(CAPABILITY_VIEW_LEVEL_HEADER));
  return Number.isInteger(level) && level >= 1 ? Math.min(level, CAPABILITY_VIEW_LEVEL) : 1;
};

/**
 * The level of the page that draws what Core fetched for it: a search preview, a dashboard tile, a form's answer or
 * a chat. The page is built with its app, which can be older than Core. Pages name their level since level 3; before, they drew 2.
 */
export const pageViewLevel = (headers: Headers): number => (headers.has(CAPABILITY_VIEW_LEVEL_HEADER) ? capabilityViewLevel(headers) : 2);
