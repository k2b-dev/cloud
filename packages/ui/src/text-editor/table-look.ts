/** What the look of a grid needs beyond its styles: the grips under the pointer, the cut in the frame, and new widths. */
import type { EditorView } from "@codemirror/view";
import type { TableTools } from "./table";

/** The grips in the first column that can show now. */
const FIRST_GRIPS = ["[data-current]", "[data-hovered]", "[data-open]", ".k2b-ste-columnArrow"]
  .map((shown) => `tr > :first-child > .k2b-ste-grip${shown}`)
  .join();
/**
 * The first column stands still while the others scroll, so it is a layer of its own, and its grips lie below the field. The
 * field leaves out the place of each one that shows: the frame does not run through it, and a press there meets the grip.
 */
export const cutFrame = (wrap: HTMLElement, field: HTMLElement): void => {
  const holes = field.style.zIndex === "2" && field.dataset.state ? [...wrap.querySelectorAll(FIRST_GRIPS)] : [];
  // Over another column there is nothing to measure, which every letter would pay for.
  if (!holes.length) {
    if (field.style.clipPath) field.style.clipPath = "";
    return;
  }
  const box = field.getBoundingClientRect();
  const scale = box.width / field.offsetWidth || 1;
  const cut = holes.flatMap((grip) => {
    if (getComputedStyle(grip).visibility !== "visible") return [];
    // The pill with its ring; an arrow has no ground, so its whole button counts.
    const arrow = grip.matches(".k2b-ste-columnArrow");
    const { left, top, right, bottom } = (arrow ? grip : grip.firstElementChild!).getBoundingClientRect();
    const ring = arrow ? 0 : 1;
    const [x0, y0] = [(left - box.left) / scale - ring, (top - box.top) / scale - ring];
    const [x1, y1] = [(right - box.left) / scale + ring, (bottom - box.top) / scale + ring];
    return `M${x0} ${y0}H${x1}V${y1}H${x0}Z`;
  });
  field.style.clipPath = cut.length ? `path(evenodd, "M-9 -9H99999V99999H-9Z${cut.join("")}")` : "";
};

/** Shows the grips of the row and of the column under the pointer; without a cell, none. */
export const hoverCell = (wrap: HTMLElement, field: HTMLElement, cell: HTMLElement | null | undefined): void => {
  const shown = new Set(
    cell
      ? [cell.closest("tr")!.querySelector(".k2b-ste-rowMenu"), wrap.querySelector(`.k2b-ste-columnMenu[data-c="${cell.dataset.c}"]`)]
      : [],
  );
  const before = [...wrap.querySelectorAll(".k2b-ste-grip[data-hovered]")];
  if (before.length === shown.size && before.every((grip) => shown.has(grip))) return;
  for (const grip of before) grip.removeAttribute("data-hovered");
  for (const grip of shown) grip?.setAttribute("data-hovered", "");
  cutFrame(wrap, field);
};

/** What lies over a column that goes on behind an edge: 16px of fading content, and the outer pixel of the frame. */
const EDGE = 17;
/** Scrolls a cell out from below the first column and the strip of "+ column", so that its whole frame shows. */
export const showColumn = (wrap: HTMLElement, cell: HTMLElement): void => {
  const [bounds, box, first] = [wrap, cell, wrap.querySelector("tr > :first-child")!].map((element) => element.getBoundingClientRect());
  const start = bounds!.left + first!.width + EDGE;
  const end = bounds!.right - (wrap.querySelector<HTMLElement>(".k2b-ste-addColumn")?.offsetWidth ?? 0) - EDGE;
  if (wrap.scrollLeft && box!.left < start) wrap.scrollLeft -= start - box!.left;
  else if (box!.right > end) wrap.scrollLeft += box!.right - end;
};

/** The columns find their widths anew. The next drawing of the choice holds them again. */
export const freeWidths = (table: HTMLTableElement): void => {
  table.querySelector("colgroup")?.remove();
  table.removeAttribute("style");
  delete table.dataset.sized;
};

/** The room in which the widths of a grid were last held. */
const rooms = new WeakMap<HTMLElement, number>();
/** Held widths do not follow another room, such as a window of another size, so the columns share it anew. */
export const fitTable = (view: EditorView, { chosenWrap, show }: TableTools, wrap: HTMLElement, room: number): void => {
  const before = rooms.get(wrap);
  rooms.set(wrap, room);
  const table = wrap.querySelector("table");
  if (!table?.dataset.sized || before === undefined || before === room) return;
  freeWidths(table);
  if (chosenWrap(view) === wrap && wrap.dataset.activeR) show(view, wrap);
};
