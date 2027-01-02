/**
 * What stands between a list's search and filters (`Pane filters`) and the list itself: nothing. Parts that only say
 * something about the list and stand before it among the pane's children belong above the bar, so the pane draws them
 * there. A part is known by its name on its root (`data-k2-part`), which the server's markup and the browser's element
 * both carry, so both draw the same. An application's own markup has no such name and keeps its place: it may be the list.
 */

/** Parts that never are a list: words, figures, notices and rows of controls. */
const SAYS = new Set([
  "Band",
  "Bar",
  "Button",
  "Cells",
  "Chip",
  "Facts",
  "FactGrid",
  "Figures",
  "Figures.List",
  "Inline",
  "ListOrder",
  "Notice",
  "Pending",
  "Progress",
  "Prose",
  "RangeBar",
  "Spark",
  "StatusRow",
  "Tabs",
  "Text",
  "Tools",
]);
/** Parts in a layer of their own: they take no place before the list. */
const FLOATS = new Set(["Announcer", "Dialog", "Drawer", "Popover", "Toast", "UnsavedBar", "VisuallyHidden"]);
/** In a section: a list, or what stands in its place. */
const HOLDS_LIST = [
  "Board",
  "Calendar",
  "Canvas",
  "Digest",
  "Done",
  "Empty",
  "Failed",
  "List",
  "Loading",
  "Row",
  "Table",
  "Tiles",
  "VirtualList",
  "VirtualTableBody",
];
const listMarkup = new RegExp(`data-k2-part="(?:${HOLDS_LIST.join("|")})"`);
const listSelector = HOLDS_LIST.map((name) => `[data-k2-part="${name}"]`).join(",");

const openingTag = /^(?:\s|<!--[\s\S]*?-->)*<[a-z](?:[^>"]|"[^"]*")*>/;
/** The part's name, and whether a list stands in it. */
const partOf = (item: unknown): { name: string | undefined; list: () => boolean } | undefined => {
  if (typeof item !== "object" || item === null) return undefined;
  if (typeof Element !== "undefined" && item instanceof Element)
    return { name: item.getAttribute("data-k2-part") ?? undefined, list: () => item.querySelector(listSelector) !== null };
  if (!("t" in item) || typeof item.t !== "string") return undefined;
  const markup = item.t;
  return { name: /\sdata-k2-part="([^"]+)"/.exec(openingTag.exec(markup)?.[0] ?? "")?.[1], list: () => listMarkup.test(markup) };
};

export const saysOnly = (item: unknown): boolean => {
  if (typeof item === "string" || typeof item === "number") return item !== "";
  const part = partOf(item);
  return part?.name !== undefined && (SAYS.has(part.name) || (part.name === "Section" && !part.list()));
};
const floats = (item: unknown): boolean => {
  const name = partOf(item)?.name;
  return name !== undefined && FLOATS.has(name);
};

/**
 * Splits a pane's children into what belongs above the bar (while there is one, `bar`) and the list. `raised` remembers
 * what stands above it: it stays there, also when the list before it in the children comes back.
 */
export const splitAtList = <Item>(items: readonly Item[], bar: boolean, raised: WeakSet<object>): { lead: Item[]; list: Item[] } => {
  const lead: Item[] = [];
  const list: Item[] = [];
  let before = bar;
  for (const item of items) {
    const known = typeof item === "object" && item !== null;
    if (known && raised.has(item)) lead.push(item);
    else if (before && saysOnly(item)) {
      if (known) raised.add(item);
      lead.push(item);
    } else {
      // nothing (`Show` without its part) says nothing about what follows
      if (known && !floats(item)) before = false;
      list.push(item);
    }
  }
  return { lead, list };
};
