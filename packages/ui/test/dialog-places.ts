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

/**
 * Whether a person sees all of it: inside the window, above the fade at the lower edge of a pane that scrolls further,
 * and nothing lies over its middle, such as a fixed row of buttons.
 */
export const inSight = async (part: Locator) => {
  await settled(part.page());
  return part.evaluate((element) => {
    const box = element.getBoundingClientRect();
    if (!box.width || box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) return false;
    const pane = element.closest(".k2-scroll");
    const fade = pane ? Number.parseFloat(getComputedStyle(pane).getPropertyValue("--k2-fade")) || 0 : 0;
    if (pane && box.bottom > pane.getBoundingClientRect().bottom - fade + 0.5) return false;
    const over = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return over !== null && (element.contains(over) || over.contains(element));
  });
};
