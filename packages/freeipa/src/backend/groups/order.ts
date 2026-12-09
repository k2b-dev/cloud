/** Members the group screen gets with its first HTML; the rest comes from `members` when the list reaches its end. */
export const OVERVIEW_MEMBERS = 100;

/**
 * People by the name the screens show (the display name, else the handle), then the handle: the same order on the
 * server and in the browser, so the first page and the whole list line up.
 */
export const byName = (a: { handle: string; displayName: string | null }, b: { handle: string; displayName: string | null }): number => {
  const [x, y] = [(a.displayName || a.handle).toLowerCase(), (b.displayName || b.handle).toLowerCase()];
  if (x !== y) return x < y ? -1 : 1;
  return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0;
};
