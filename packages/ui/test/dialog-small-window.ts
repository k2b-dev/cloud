import type { Locator } from "playwright";
import { settled } from "./browser";

/**
 * A dialog in a window of `height` px, as with a phone's keyboard open or in a small window: whether every button of
 * its foot stands in the window, and whether its content scrolls to its end above them. The window has its size back
 * afterwards.
 */
export const inSmallWindow = async (dialog: Locator, height = 440) => {
  const page = dialog.page();
  const size = page.viewportSize()!;
  await page.setViewportSize({ ...size, height });
  await settled(page);
  const found = await dialog.evaluate((element) => {
    const body = element.querySelector<HTMLElement>(".k2-dialog-body")!;
    body.scrollTop = body.scrollHeight;
    const end = body.lastElementChild!.getBoundingClientRect().bottom;
    const foot = element.querySelector('[data-slot="foot"]')!;
    const buttons = [...foot.querySelectorAll(".k2-bar-end .k2-btn")].map((button) => button.getBoundingClientRect());
    return {
      buttons: buttons.length > 0 && buttons.every((box) => box.top >= 0 && box.bottom <= window.innerHeight),
      end: end <= Math.min(...buttons.map((box) => box.top)) + 1,
    };
  });
  await page.setViewportSize(size);
  await settled(page);
  return found;
};
