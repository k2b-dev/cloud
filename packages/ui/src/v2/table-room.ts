/** A `Canvas` as high as what it holds. */
const drawing = ".k2-canvas:not([data-fill], [data-height])";

/**
 * Whether a table fits its place (`data-k2-fits`, "true" or "false"), for the two ways v2.css keeps the headings in view: a
 * table that fits gives up its own scroll area, so its headings stick in the column; a wider one keeps it, and there each
 * heading of a group also needs to know how far down the table it and the next one stand. Measured when a size changes or other rows come:
 * nothing here moves a heading.
 */
const measure = (places: Iterable<HTMLElement>) => {
  const all = [...places];
  const sized = all.flatMap((place) => {
    const table = place.querySelector<HTMLElement>(":scope > .k2-table");
    // a table whose phone form shows has no width: it keeps what it was
    if (!table || !place.clientWidth) return [];
    // a place that an application gives a fixed height scrolls the rows itself
    return [{ place, fits: place.scrollWidth <= place.clientWidth && table.offsetHeight <= place.clientHeight + 1 }];
  });
  for (const { place, fits } of sized) if (place.dataset.k2Fits !== String(fits)) place.dataset.k2Fits = String(fits);
  const found = sized.map(({ place }) => {
    const style = getComputedStyle(place);
    // the headings follow the way of the area, instead of sticking
    const follows = style.getPropertyValue("--k2-table-heads").trim() !== "";
    const top = place.getBoundingClientRect().top;
    const groups =
      follows && place.hasAttribute("data-grouped")
        ? [...place.querySelectorAll<HTMLElement>(":scope > .k2-table > tbody > tr[data-group]")].map(
            (row) => [row, row.getBoundingClientRect().top - top] as const,
          )
        : [];
    return {
      place,
      follows,
      groups,
      canvas: place.closest<HTMLElement>(drawing),
      area: follows ? areaOf(place) : undefined,
    };
  });
  const own = all.flatMap(ownArea);
  for (const { tables, pad } of own)
    for (const table of tables) {
      table.style.setProperty("--k2-table-offset", "0px");
      table.style.setProperty("--k2-table-pad", pad);
      table.style.setProperty("--k2-table-around", pad);
    }
  for (const { follows, groups, canvas, area } of found) {
    // the drawing cuts the same without being a scroll area, which would take the headings along
    if (canvas) Object.assign(canvas.style, { display: "flow-root", overflow: "clip" });
    // unless it is told, Chromium scrolls an area without a ground of its own a frame ahead of what follows its way
    if (follows && area) area.style.willChange = "scroll-position";
    for (const [index, [row, at]] of groups.entries()) {
      row.style.setProperty("--k2-table-group-at", `${at}px`);
      const next = groups[index + 1];
      if (next) row.style.setProperty("--k2-table-group-next", `${next[1]}px`);
      else row.style.removeProperty("--k2-table-group-next");
    }
  }
};

/** What scrolls the rows of the table: the column, the page's own column around it, or an area of the application. */
const areaOf = (place: HTMLElement) => {
  let at = place.parentElement;
  while (at && (at.matches(drawing) || /^(visible|clip)$/.test(getComputedStyle(at).overflowY))) at = at.parentElement;
  return at ?? undefined;
};

/**
 * The column's bars do not stick in a scroll area of an application: headings start at the top of that area, inside its
 * padding. The outermost table in there gets these values, in both its forms. A table in the details of a row takes them from
 * the table around it, with what covers it there (v2.css), so there is no case to tell apart here.
 */
const ownArea = (place: HTMLElement) => {
  // a dialog and a card are no column: the headings go with their table
  if (getComputedStyle(place).getPropertyValue("--k2-table-fits").trim() === "") return [];
  const area = areaOf(place);
  if (!area || area.matches(".k2-scroll, .k2-split, .k2-ws-main, .k2-table-scroll")) return [];
  let table = place;
  for (let at = place.parentElement; at && at !== area; at = at.parentElement)
    if (at.matches(".k2-table-scroll, .k2-table-phone")) table = at;
  const phone = table === place ? [...(place.parentElement?.querySelectorAll<HTMLElement>(":scope > .k2-table-phone") ?? [])] : [];
  return [{ tables: [table, ...phone], pad: getComputedStyle(area).paddingTop }];
};

// One observer for every table: all are read before the first one changes.
const watched = new Map<Element, HTMLElement>();
let sizes: ResizeObserver | undefined;

/** Follows the size of a table and its place. `rows` measures once more, after the rows changed. */
export const watchTableRoom = (place: HTMLElement) => {
  const parts = [place, ...place.querySelectorAll(":scope > .k2-table")];
  let frame = 0;
  if (typeof ResizeObserver !== "undefined") {
    // at once and not a frame later: a virtual list looks for what scrolls it in the same delivery
    sizes ??= new ResizeObserver((entries) => measure(new Set(entries.flatMap(({ target }) => watched.get(target) ?? []))));
    // after the first delivery: another table of the page puts its phone rows in there, which moves this one, and a box that
    // is seen for the first time in the same delivery stays undelivered
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        for (const part of parts) {
          watched.set(part, place);
          sizes?.observe(part);
        }
      });
    });
  }
  return {
    rows: () => measure([place]),
    stop: () => {
      cancelAnimationFrame(frame);
      for (const part of parts) {
        watched.delete(part);
        sizes?.unobserve(part);
      }
    },
  };
};
