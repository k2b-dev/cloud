import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import { dataColors } from "./palette";

// A menu entry with an accent (test/v2-menu-accent.demo.tsx): its words and its symbol in a palette colour, kept at
// 4.5:1 on the menu and on a marked entry, light and dark; its name stays its words; what is no palette colour, a
// danger and a disabled entry keep their own colours. At 1440 px, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-menu-accent"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withMenu = async (dark: boolean, menu: string, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: dark ? "dark" : "light" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await page.getByRole("button", { name: menu }).click();
    await page.locator(".k2-menu").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/**
 * Each entry of the open menu: its words, the colour of its words and of its symbol as rgb, and the contrast of its
 * words on the menu and on a marked entry (`--k2-n100`), each colour drawn on a canvas, so `color-mix()` and
 * `color(srgb …)` read the same in every engine.
 */
const entries = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgb = (colour: string) => {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = colour;
      paint.fillRect(0, 0, 1, 1);
      return [...paint.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (value: number[]) => {
      const [r, g, b] = value.map((channel) => {
        const share = channel / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const contrast = (a: number[], b: number[]) => {
      const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((light! + 0.05) / (dark! + 0.05)) * 100) / 100;
    };
    const menu = document.querySelector<HTMLElement>(".k2-menu")!;
    const probe = document.createElement("i");
    probe.style.background = "var(--k2-n100)";
    menu.append(probe);
    const marked = rgb(getComputedStyle(probe).backgroundColor);
    probe.remove();
    const ground = rgb(getComputedStyle(menu).backgroundColor);
    return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((entry) => {
      const words = rgb(getComputedStyle(entry.querySelector(".k2-mi-label")!).color);
      const icon = entry.querySelector(".k2-icon");
      return {
        name: entry.querySelector(".k2-mi-label")!.textContent,
        accent: entry.getAttribute("data-accent"),
        words: words.join(","),
        icon: icon ? rgb(getComputedStyle(icon).color).join(",") : null,
        onMenu: contrast(words, ground),
        onMarked: contrast(words, marked),
      };
    });
  });

/** The colour a token resolves to on the page, as rgb. */
const token = (page: Page, value: string) =>
  page.evaluate((value) => {
    const probe = document.createElement("i");
    probe.style.color = value;
    document.querySelector(".k2-menu")!.append(probe);
    const canvas = document.createElement("canvas").getContext("2d")!;
    canvas.fillStyle = getComputedStyle(probe).color;
    canvas.fillRect(0, 0, 1, 1);
    probe.remove();
    return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(",");
  }, value);

for (const dark of [false, true])
  test(`${dark ? "dark" : "light"}: an accent entry's words and symbol stand in its colour at 4.5:1, also marked; its name stays its words`, async () => {
    await withMenu(dark, "Neu", async (page) => {
      const found = await entries(page);
      const plain = await token(page, "var(--k2-text-2)");
      const gustav = found.find((entry) => entry.accent === "violet")!;
      expect(gustav.name).toBe("Seite oder Automation mit Gustav");
      expect(gustav.icon).toBe(gustav.words);
      expect(gustav.words).not.toBe(plain);
      expect(gustav.onMenu).toBeGreaterThanOrEqual(4.5);
      expect(gustav.onMarked).toBeGreaterThanOrEqual(4.5);
      // the other entries keep the menu's words
      for (const entry of found.filter((each) => each.accent === null)) expect(entry.words).toBe(plain);
      expect(await page.getByRole("menuitem", { name: "Seite oder Automation mit Gustav", exact: true }).count()).toBe(1);
      // marked by the keys, it keeps its colour on the fill
      await page.getByRole("menuitem", { name: "Seite oder Automation mit Gustav" }).hover();
      await settled(page);
      expect((await entries(page)).find((entry) => entry.accent === "violet")!.words).toBe(gustav.words);
    });
    await withMenu(dark, "Farben", async (page) => {
      const found = await entries(page);
      const accented = found.filter((entry) => entry.accent !== null && !["Akzent gesperrt", "Akzent löschen"].includes(entry.name!));
      expect(accented.map((entry) => entry.accent)).toEqual([...dataColors]);
      for (const entry of accented) {
        expect([entry.name, entry.onMenu >= 4.5, entry.onMarked >= 4.5]).toEqual([entry.name, true, true]);
        expect([entry.name, entry.icon]).toEqual([entry.name, entry.words]);
      }
      // nine colours, nine colours of words
      expect(new Set(accented.map((entry) => entry.words)).size).toBe(dataColors.length);
      // what is no palette colour stays plain; danger and disabled keep their own colours
      const byName = (name: string) => found.find((entry) => entry.name === name)!;
      expect(byName("Akzent lila")).toMatchObject({ accent: null, words: await token(page, "var(--k2-text-2)") });
      expect(byName("Akzent löschen").words).toBe(await token(page, "var(--k2-bad)"));
      expect(byName("Akzent gesperrt").words).toBe(await token(page, "var(--k2-n400)"));
    });
  });
