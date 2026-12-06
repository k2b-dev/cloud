import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";

// A menu entry can carry the state of what it stands for (MenuItem status) as a dot, and quiet words after its name
// (MenuItem aside), as the Code page's version choice has them: the running version green, one that waits amber,
// earlier ones grey; "Version 6 · aktiv seit 24.11." on one line, who switched it on below. The dot is decoration;
// the aside is part of the entry's name, smaller and muted, and the name a little stronger. test/v2-menu-status.demo.tsx
// at 1440 and 390 px, light and dark, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-menu-status"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withMenu = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: dark ? "dark" : "light" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await page.getByRole("button", { name: "Version 6 · aktiv" }).click();
    await page.getByRole("menuitemradio", { name: /^Version 7/ }).waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} px ${dark ? "dark" : "light"}: each entry shows its state as a dot, its quiet words after its name, and stays inside the screen`, async () => {
      await withMenu(width, dark, async (page) => {
        const found = await page.evaluate(() => {
          const tone = (value: string) => {
            const probe = document.createElement("i");
            probe.style.color = value;
            document.body.append(probe);
            const colour = getComputedStyle(probe).color;
            probe.remove();
            return colour;
          };
          const menu = document.querySelector<HTMLElement>(".k2-menu")!.getBoundingClientRect();
          return {
            tones: {
              ok: tone("var(--k2-ok-dot)"),
              warn: tone("var(--k2-warn-dot)"),
              grey: tone("var(--k2-n300)"),
              waits: tone("var(--k2-warn)"),
              quiet: tone("var(--k2-subtle)"),
            },
            inside: menu.left >= 0 && menu.right <= window.innerWidth,
            entries: [...document.querySelectorAll<HTMLElement>('.k2-menu [role="menuitemradio"]')].map((entry) => {
              const dot = entry.querySelector<HTMLElement>(".k2-mi-dot");
              const label = entry.querySelector<HTMLElement>(".k2-mi-label")!;
              const aside = entry.querySelector<HTMLElement>(".k2-mi-aside");
              const box = dot?.getBoundingClientRect();
              return {
                dot: dot ? getComputedStyle(dot).backgroundColor : null,
                hidden: dot?.getAttribute("aria-hidden") ?? null,
                size: box ? `${Math.round(box.width)}x${Math.round(box.height)}` : null,
                weight: getComputedStyle(label).fontWeight,
                aside: aside
                  ? {
                      words: aside.textContent,
                      colour: getComputedStyle(aside).color,
                      smaller: Number.parseFloat(getComputedStyle(aside).fontSize) < Number.parseFloat(getComputedStyle(label).fontSize),
                      muted: getComputedStyle(aside).color !== getComputedStyle(label).color,
                      // on the name's line: its middle within the name's box
                      sameLine:
                        Math.abs(
                          aside.getBoundingClientRect().top +
                            aside.getBoundingClientRect().height / 2 -
                            (label.getBoundingClientRect().top + label.getBoundingClientRect().height / 2),
                        ) <= 2,
                    }
                  : null,
                words: Math.round(label.getBoundingClientRect().left),
              };
            }),
          };
        });
        const { ok, warn, grey, waits, quiet: subtle } = found.tones;
        const quiet = { colour: subtle, smaller: true, muted: true, sameLine: true };
        expect(found.entries.map(({ dot, hidden, size, weight, aside }) => ({ dot, hidden, size, weight, aside }))).toEqual([
          // the one that waits says so in the words of a warning
          { dot: warn, hidden: "true", size: "8x8", weight: "500", aside: { words: " · bereit, noch aus", ...quiet, colour: waits } },
          { dot: ok, hidden: "true", size: "8x8", weight: "500", aside: { words: " · aktiv seit 24.11.", ...quiet } },
          { dot: grey, hidden: "true", size: "8x8", weight: "500", aside: { words: " · 18.11. bis 24.11.", ...quiet } },
          { dot: grey, hidden: "true", size: "8x8", weight: "500", aside: { words: " · nie aktiv", ...quiet } },
        ]);
        expect(new Set([ok, warn, grey]).size).toBe(3);
        expect(new Set(found.entries.map((entry) => entry.words)).size).toBe(1);
        expect(found.inside).toBe(true);
        // the aside is part of the entry's name, the dot adds nothing; the second line stays a description
        await expect(page.getByRole("menuitemradio", { name: "Version 6 · aktiv seit 24.11." }).count()).resolves.toBe(1);
        await expect(page.getByRole("menuitemradio", { name: "Version 6 · aktiv seit 24.11." }).getAttribute("aria-checked")).resolves.toBe(
          "true",
        );
      });
    });

test("forced colours: a state dot stays drawn, in the system's text colour", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  try {
    await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await page.getByRole("button", { name: "Version 6 · aktiv" }).click();
    await page.locator(".k2-menu").waitFor();
    await settled(page);
    const found = await page.evaluate(() => {
      const dots = [...document.querySelectorAll<HTMLElement>(".k2-menu .k2-mi-dot")].map((dot) => getComputedStyle(dot).backgroundColor);
      const probe = document.createElement("i");
      probe.style.color = "CanvasText";
      document.body.append(probe);
      const text = getComputedStyle(probe).color;
      probe.remove();
      return { dots, text };
    });
    expect(found.dots).toEqual([found.text, found.text, found.text, found.text]);
  } finally {
    await page.close();
  }
});
