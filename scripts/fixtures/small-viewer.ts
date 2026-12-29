import { expect } from "bun:test";
import type { Locator, Page } from "playwright";

/** Exercise the real owning head, the compact tools and the modal above the still-mounted file. */
export async function checkSmallViewer(page: Page, place: Locator, expand: Locator, pdf = true) {
  const small = place.locator('dialog.k2-lightbox[data-inline][data-compact][role="group"]:not([open])');
  await small
    .locator(pdf ? '[data-pdf-page="0"] img' : ".k2-lightbox-image")
    .first()
    .waitFor({ timeout: 10000 });
  expect(await small.locator(".k2-lightbox-name, .k2-lightbox-actions").count()).toBe(0);
  expect(
    await small.evaluate((dialog) => {
      const tools = dialog.querySelector(".k2-lightbox-tools")!;
      const box = dialog.getBoundingClientRect();
      const parent = dialog.parentElement!.parentElement!.getBoundingClientRect();
      const strip = tools.getBoundingClientRect();
      const centers = [...tools.querySelectorAll("button, input")]
        .map((node) => node.getBoundingClientRect())
        .filter((rect) => rect.height)
        .map((rect) => rect.top + rect.height / 2);
      return {
        edges: [box.left - parent.left, parent.right - box.right, box.bottom - strip.bottom].map(Math.round),
        square: getComputedStyle(dialog).borderRadius,
        lines: [getComputedStyle(tools).borderTopWidth, getComputedStyle(tools).borderBottomWidth].every((width) => parseFloat(width) > 0),
        // no host adds a second line under the strip's own; a frame around the whole app is not one
        once: (() => {
          for (let host = dialog.parentElement; host && host.getBoundingClientRect().bottom <= box.bottom + 1; host = host.parentElement) {
            const { borderBottomWidth, borderLeftWidth } = getComputedStyle(host);
            if (parseFloat(borderBottomWidth) > 0 && !parseFloat(borderLeftWidth)) return false;
          }
          return true;
        })(),
        line: centers.length > 1 && Math.max(...centers) - Math.min(...centers) <= 1,
      };
    }),
  ).toEqual({ edges: [0, 0, 0], square: "0px", lines: true, once: true, line: true });
  if (pdf) {
    const jump = small.locator(".k2-lightbox-jump");
    await jump.fill("2");
    await jump.press("Enter");
    await small.locator('[data-pdf-page="1"] img').waitFor();
  }
  await expand.focus();
  await expand.press("Enter");
  const large = page.locator("dialog.k2-lightbox[open]");
  await large
    .locator(pdf ? '[data-pdf-page="1"] img' : ".k2-lightbox-image")
    .first()
    .waitFor({ timeout: 10000 });
  if (pdf) {
    const field = large.locator(".k2-lightbox-jump");
    if (await large.locator(".k2-lightbox-tools").count()) expect(await field.inputValue()).toBe("2");
    else {
      // a phone names the page in its menu
      await large.getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ }).click();
      await page.getByRole("menuitem", { name: /2 \/ \d+$/ }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
    }
  }
  await page.keyboard.press("Escape");
  await large.waitFor({ state: "detached" });
  expect(await expand.evaluate((button) => document.activeElement === button)).toBe(true);
  await small.waitFor({ state: "visible" });
  await expand.press("Enter");
  await large.getByRole("button", { name: /^(Close|Schließen)$/ }).click();
  await large.waitFor({ state: "detached" });
  expect(await expand.evaluate((button) => document.activeElement === button)).toBe(true);
  await expand.blur();
}
