import { carrying } from "./row-drag";

/** A sidebar place that takes a dragged row (`navDrop`), as `Nav` item `drop`. */
export type NavDrop = {
  /** Binds the place's element (internal: `Nav` calls it once the entry stands). */
  bind: (element: HTMLElement) => void;
};

/**
 * Lets a `Nav` place take a row dragged onto it (`Row drag`), such as a mail onto a folder: while a row it `accepts`
 * (all, when left out) is over it, the place shows the blue of a selection with its edge (`data-drop-over`), and on
 * release `onDrop` gets the row's `data`. A part of its own, as `navTree` and `menuPanel`: only an app that drops onto
 * its sidebar carries this code. Dragging is for the pointer; give the same move a keyboard way too (the row's menu,
 * "Verschieben").
 */
export const navDrop = (drop: { accepts?: (data: unknown) => boolean; onDrop: (data: unknown) => void }): NavDrop => ({
  bind: (element) => {
    const on = (event: DragEvent) => {
      const data = carrying()?.data;
      const takes = data !== undefined && (drop.accepts?.(data) ?? true);
      element.toggleAttribute("data-drop-over", takes && (event.type === "dragenter" || event.type === "dragover"));
      if (!takes) return;
      event.preventDefault();
      if (event.type === "drop") drop.onDrop(data);
    };
    for (const type of ["dragenter", "dragover", "dragleave", "drop"] as const) element.addEventListener(type, on);
  },
});
