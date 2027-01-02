import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tab-focus.client";

// The keyboard's focus on a tab (test/v2-tab-focus.client.tsx) is the ring of every other control, whole on all four
// sides wherever tabs stand: nothing cuts it, it lies around the tab's words, and nothing moves when it comes.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; } *, *::before, *::after { transition: none !important; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tab-focus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, theme: "light" | "dark", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de" data-theme="${theme}" class="${theme}"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Focus as the keyboard gives it: the browser shows it (`:focus-visible`) after a key. */
const focus = async (page: Page, control: Locator) => {
  await page.keyboard.press("Shift");
  await control.focus();
  expect(await control.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
};

/** The ring of a focused tab: its colours, its room around the words, and the first box that cuts it. */
const ring = (tab: Locator) =>
  tab.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    const box = element.getBoundingClientRect();
    const px = (value: string) => Number.parseFloat(value) || 0;
    // the place of the `::after`, from the tab's padding box
    const own = getComputedStyle(element);
    const left = box.left + px(own.borderLeftWidth) + px(style.left);
    const top = box.top + px(own.borderTopWidth) + px(style.top);
    const around = { left, top, right: left + px(style.width), bottom: top + px(style.height) };
    // the tab's symbol, words, count and end symbol; the words a symbol says to assistive technology are not seen
    const parts = [...element.childNodes].flatMap((part) => {
      if (part instanceof HTMLElement) return part.matches(".k2-hidden-text") ? [] : [part.getBoundingClientRect()];
      if (!part.textContent?.trim()) return [];
      const range = document.createRange();
      range.selectNodeContents(part);
      return [range.getBoundingClientRect()];
    });
    const words = {
      left: Math.min(...parts.map((part) => part.left)),
      right: Math.max(...parts.map((part) => part.right)),
      top: Math.min(...parts.map((part) => part.top)),
      bottom: Math.max(...parts.map((part) => part.bottom)),
    };
    const spread = 3;
    let cut: string | undefined;
    for (let parent = element.parentElement; parent && !cut; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent);
      const clip = parent.getBoundingClientRect();
      const clipsX = parentStyle.overflowX !== "visible";
      const clipsY = parentStyle.overflowY !== "visible";
      if (clipsX && (around.left - spread < clip.left - 0.5 || around.right + spread > clip.right + 0.5)) cut = parent.className;
      if (clipsY && (around.top - spread < clip.top - 0.5 || around.bottom + spread > clip.bottom + 0.5)) cut = parent.className;
    }
    return {
      look: { border: style.borderTopColor, width: style.borderTopWidth, shadow: style.boxShadow, radius: style.borderTopLeftRadius },
      whole: around.left <= words.left - 1 && around.right >= words.right + 1 && around.bottom - around.top >= 24,
      middle: Math.abs((around.top + around.bottom) / 2 - (words.top + words.bottom) / 2) <= 2,
      cut,
      image: own.backgroundImage,
    };
  });

for (const [width, theme] of [
  [1440, "light"],
  [1440, "dark"],
  [390, "light"],
] as const)
  test(`${width} px, ${theme}: every tab shows the ring of a button, whole, and nothing moves`, async () => {
    await withPage(width, theme, async (page) => {
      const reference = page.getByRole("button", { name: "Vergleich" });
      await focus(page, reference);
      await settled(page);
      const wanted = await reference.evaluate((button) => {
        const style = getComputedStyle(button);
        return { border: style.borderTopColor, width: style.borderTopWidth, shadow: style.boxShadow, radius: style.borderTopLeftRadius };
      });
      const lists = page.locator(".k2-tabs-nav");
      let seen = 0;
      for (let list = 0; list < (await lists.count()); list += 1) {
        const tabs = lists.nth(list).locator(".k2-tab");
        for (let index = 0; index < (await tabs.count()); index += 1) {
          const tab = tabs.nth(index);
          // a tab without room waits in "More"
          if (!(await tab.isVisible()) || (await tab.getAttribute("data-overflow")) !== null) continue;
          const place = () =>
            page.evaluate(() =>
              [...document.querySelectorAll(".k2-tab, .k2-tabs-nav, .k2-bar, .k2-section")].map((part) => {
                const box = part.getBoundingClientRect();
                return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
              }),
            );
          await reference.focus();
          await settled(page);
          const before = await place();
          await focus(page, tab);
          await settled(page);
          const name = `${list}/${index} ${await tab.innerText()}`;
          const found = await ring(tab);
          expect([name, found]).toEqual([name, { look: wanted, whole: true, middle: true, cut: undefined, image: "none" }]);
          expect([name, await place()]).toEqual([name, before]);
          seen += 1;
        }
      }
      expect(seen).toBeGreaterThanOrEqual(width === 390 ? 8 : 18);
    });
  }, 40_000);

test("with forced colors a focused tab shows the system's outline and no second ring", async () => {
  await withPage(1440, "light", async (page) => {
    await page.emulateMedia({ forcedColors: "active" });
    const tab = page.getByRole("link", { name: "Notizen" }).first();
    await focus(page, tab);
    await settled(page);
    expect(
      await tab.evaluate((element) => {
        const style = getComputedStyle(element);
        return [`${style.outlineWidth} ${style.outlineStyle}`, getComputedStyle(element, "::after").content];
      }),
    ).toEqual(["2px solid", "none"]);
  });
}, 20_000);
