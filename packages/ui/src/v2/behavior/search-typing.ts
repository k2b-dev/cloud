/** The columns (`k2-scroll`) in whose search somebody types a word now (filter-hold.ts). */
const typing = new WeakSet<Element>();

export const setTyping = (column: Element, on: boolean) => {
  if (on) typing.add(column);
  else typing.delete(column);
};

/** Somebody types in the search above this list: its results start at the first one, not at a place kept from before. */
export const typesAbove = (list: Element | undefined) => {
  const column = list?.closest(".k2-scroll");
  return !!column && typing.has(column);
};
