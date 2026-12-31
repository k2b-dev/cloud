/** The columns (`k2-scroll`) whose search or filters a person changes now (filter-hold.ts). */
const used = new WeakSet<Element>();

export const setSearchUsed = (column: Element, on: boolean) => {
  if (on) used.add(column);
  else used.delete(column);
};

/** Somebody changes the search above this list. Its rows stay where they are then, also when a place was kept for them. */
export const searchUsedAbove = (list: Element | undefined) => {
  const column = list?.closest(".k2-scroll");
  return !!column && used.has(column);
};
