/** Steps in a drawn table for tests without a layout: the grid has one input field, and its cells are only drawn. */

export const tableField = (root: ParentNode) => root.querySelector<HTMLElement>(".k2b-ste-field")!;

/** The cell that the field stands for while it has the focus. */
export const chosenCell = (root: ParentNode): HTMLElement | null => {
  const wrap = tableField(root)?.closest<HTMLElement>(".k2b-ste-table");
  if (!wrap || wrap.ownerDocument.activeElement !== tableField(root)) return null;
  const { activeR, activeC } = wrap.dataset;
  return wrap.querySelector(`.k2b-ste-cell[data-r="${activeR}"][data-c="${activeC}"]`);
};

/** One click on a cell; a chosen one stays as it is, because a second click would open it. */
export const chooseCell = (cell: HTMLElement) => {
  if (chosenCell(cell.closest(".k2b-ste-table")!.parentElement!) === cell) return;
  cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  window.dispatchEvent(new MouseEvent("mouseup"));
};

export const pressInTable = (root: ParentNode, key: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
  tableField(root).dispatchEvent(event);
  return event;
};

/** Waits for the first action of a menu or its keys: the part that knows them loads after the editor. */
export const until = async (done: () => boolean) => {
  for (let tries = 0; tries < 400 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
};
