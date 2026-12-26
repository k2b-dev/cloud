/**
 * The lists that keep the focus of their rows (`keepRowFocus`). A menu that is open while a choice in it makes the list
 * draw its row again leaves the page with its button, so it asks here where the focus goes: to the same button of the
 * new row. A module of its own, so a menu loads none of the lists' code.
 */
export const rowKeepers = new Set<() => HTMLElement | undefined>();

/** The control that stands for the focused one of a row drawn again just now; nothing otherwise. */
export const controlDrawnAgain = (): HTMLElement | undefined => {
  for (const keeper of rowKeepers) {
    const control = keeper();
    if (control) return control;
  }
  return undefined;
};
