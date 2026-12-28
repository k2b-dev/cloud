import type { Locator } from "playwright";
import { settled } from "./browser";

/**
 * Where a dialog, its cards, its fields and the buttons of its foot stand, and how far its content is scrolled: the
 * same before and after a step when nothing jumps.
 */
export const dialogPlaces = async (dialog: Locator) => {
  await settled(dialog.page());
  return dialog.evaluate((element) => {
    const body = element.querySelector<HTMLElement>(".k2-dialog-body")!;
    const parts = [element, body, ...element.querySelectorAll('.k2-tile-button, .k2-input, [data-slot="foot"] .k2-bar-end .k2-btn')];
    return {
      scrolled: Math.round(body.scrollTop),
      parts: parts.map((part) => {
        const box = part.getBoundingClientRect();
        return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
      }),
    };
  });
};
