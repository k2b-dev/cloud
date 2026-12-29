/** A page in the scroll area, in CSS pixels. */
type Size = { width: number; height: number };
/** The scroll area: its visible size and the room the stylesheet leaves around and between the pages. */
export type PagesView = Size & { inset: number; gap: number };
type Scroll = { left: number; top: number };

/**
 * A page and a point of it: a share of its width and height, so the place holds when other pages come or go. Above a page,
 * in the room before it, `y` counts pixels and is negative.
 */
export type PagePlace = { page: number; x: number; y: number };

/** Where the stylesheet puts the pages: one under the other, each in the middle (`.k2-lightbox-pdf-stack`). */
const layout = (pages: readonly Size[], view: PagesView) => {
  const across = pages.reduce((most, page) => Math.max(most, page.width + 2 * view.inset), view.width);
  let top = view.inset;
  const boxes = pages.map(({ width, height }) => {
    const box = { left: (across - width) / 2, top, width, height };
    top += height + view.gap;
    return box;
  });
  return { boxes, across, down: top - view.gap + view.inset };
};

/** The height of the pages with the room around them. */
export const heightOf = (pages: readonly Size[], view: PagesView) => layout(pages, view).down;

/** The place at a point of all that scrolls. */
export const placeAt = (pages: readonly Size[], view: PagesView, point: Scroll): PagePlace => {
  const { boxes } = layout(pages, view);
  const found = boxes.findIndex((box) => box.top + box.height > point.top);
  const page = found < 0 ? pages.length - 1 : found;
  const box = boxes[page];
  if (!box) return { page: 0, x: 0, y: 0 };
  const y = point.top - box.top;
  return { page, x: (point.left - box.left) / box.width, y: y < 0 ? y : y / box.height };
};

/** The pages without the room around them: their size, and where `place` is in them. */
export const partAt = (pages: readonly Size[], gap: number, place: PagePlace): Size & Scroll => {
  const { boxes, across, down } = layout(pages, { width: 0, height: 0, inset: 0, gap });
  const box = boxes[Math.min(place.page, pages.length - 1)] ?? { left: 0, top: 0, width: 0, height: 0 };
  const top = box.top + (place.y < 0 ? place.y : place.y * box.height);
  return { width: across, height: down, left: box.left + place.x * box.width, top };
};

/**
 * The scroll position that shows `place` in these pages, and the pages in view there. It stands inside the room the
 * stylesheet leaves, which can have bars over it and changes with the look. A page past the end is the last one.
 */
export const viewAt = (pages: readonly Size[], view: PagesView, place: PagePlace): Scroll & { shown: number[] } => {
  const { boxes, across, down } = layout(pages, view);
  const page = Math.min(place.page, pages.length - 1);
  const box = boxes[page];
  if (!box) return { left: 0, top: 0, shown: [] };
  const y = page < place.page ? 0 : place.y;
  const within = (value: number, most: number) => Math.max(0, Math.min(value, most));
  const top = within(box.top + (y < 0 ? y : y * box.height) - view.inset, down - view.height);
  const shown = boxes.flatMap((other, index) => (other.top < top + view.height && other.top + other.height > top ? [index] : []));
  return { left: within(box.left + place.x * box.width - view.inset, across - view.width), top, shown: shown.length ? shown : [page] };
};
