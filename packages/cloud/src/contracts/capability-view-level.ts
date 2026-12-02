/**
 * The block kinds a reader of capability views draws. Whoever calls a capability names its level; an app that answers a
 * caller of a lower level sends the newer blocks as `Text` (`blocks/view-level.ts`), so an older Core never meets a kind
 * it does not know. Level 1 is every release before the header existed. A new kind raises the level.
 */
export const CAPABILITY_VIEW_LEVEL = 2;
export const CAPABILITY_VIEW_LEVEL_HEADER = "x-cloud-view-level";

/** The level a caller names, at most this release's own; 1 without a usable header. */
export const capabilityViewLevel = (headers: Headers): number => {
  const level = Number(headers.get(CAPABILITY_VIEW_LEVEL_HEADER));
  return Number.isInteger(level) && level >= 1 ? Math.min(level, CAPABILITY_VIEW_LEVEL) : 1;
};
