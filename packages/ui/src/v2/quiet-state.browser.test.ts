import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-quiet-state.client";
import { measureV2Layout } from "./testing";

// A quiet state (`Chip status quiet`, test/v2-quiet-state.client.tsx): a grey OK dot, coloured problem dots and the word,
// without the tinted round of a chip, on the same height as a chip, named by its word. A good state's word is in the
// ink of the text; a delay or a fault colours its word too, keeping the row's weight (#5059).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-quiet-state.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

for (const width of [1440, 1024, 390])
  test(`at ${width}: a quiet state is its coloured dot and its word, in the state's ink when it needs a look, as high as a chip`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const ink = getComputedStyle(document.querySelector(".k2-row-l1")!).color;
        const chips = [...document.querySelectorAll('.k2-row:not([data-states]) [data-k2-part="Chip"]')];
        const tone = (name: string) => {
          const probe = document.createElement("span");
          probe.style.color = `var(${name})`;
          document.body.append(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        };
        return {
          ink,
          neutral: tone("--k2-n400"),
          okDot: tone("--k2-ok-dot"),
          warn: tone("--k2-warn-ink"),
          bad: tone("--k2-bad"),
          states: chips.map((chip) => {
            const style = getComputedStyle(chip);
            return {
              word: chip.textContent,
              background: style.backgroundColor,
              color: style.color,
              weight: style.fontWeight,
              dot: getComputedStyle(chip.querySelector(".k2-dot")!).backgroundColor,
              height: Math.round(chip.getBoundingClientRect().height),
            };
          }),
        };
      });
      const [aktiv, verzug, gestoppt, loud] = found.states;
      // OK is normal: only a problem calls for colour.
      expect([aktiv!.dot, verzug!.dot, gestoppt!.dot]).toEqual([found.neutral, "rgb(245, 158, 11)", "rgb(239, 68, 68)"]);
      for (const quiet of [aktiv!, verzug!, gestoppt!]) {
        expect(quiet.background).toBe("rgba(0, 0, 0, 0)");
        expect(quiet.height).toBe(loud!.height);
      }
      // a good state stays quiet: its word in the ink of the text; a state that needs a look (an urgency, a delay)
      // says it through colour and mark, in the same weight as the row
      expect([aktiv!.color, aktiv!.weight]).toEqual([found.ink, "400"]);
      expect([verzug!.color, verzug!.weight]).toEqual([found.warn, "400"]);
      expect([gestoppt!.color, gestoppt!.weight]).toEqual([found.bad, "400"]);
      expect(found.warn).not.toBe(found.ink);
      // the full chip beside them keeps its tinted round, and its dot the green of that ground: one mark, one system
      expect(loud!.background).not.toBe("rgba(0, 0, 0, 0)");
      expect(loud!.dot).toBe(found.okDot);
      // an unread row is a signal, not an OK state: its dot is green
      expect(
        await page.locator(".k2-row[data-unread] > .k2-row-lead > .k2-dot").evaluate((dot) => getComputedStyle(dot).backgroundColor),
      ).toBe(found.okDot);
      // the word carries the meaning: the dot says nothing of its own
      expect(await page.getByText("Verzug", { exact: true }).count()).toBe(1);
      expect(
        await page
          .locator('.k2-row:not([data-states]) [data-k2-part="Chip"][data-quiet] .k2-dot')
          .evaluateAll((dots) => dots.map((dot) => dot.getAttribute("aria-label"))),
      ).toEqual([null, null, null]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      const typography = await page.locator(".k2-row[data-states]").evaluate((row) => {
        const styles = new Set<string>();
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent?.trim()) continue;
          const element = walker.currentNode.parentElement;
          if (!element || element.closest(".ti")) continue;
          const style = getComputedStyle(element);
          styles.add(`${style.fontSize}/${style.fontWeight}`);
        }
        return {
          count: styles.size,
          row: getComputedStyle(row).fontWeight,
          chips: [...row.querySelectorAll(".k2-chip")].map((chip) => getComputedStyle(chip).fontWeight),
        };
      });
      expect(typography.chips).toEqual([typography.row, typography.row]);
      expect(typography.count).toBeLessThanOrEqual(2);
    });
  });

test("the dot of a full OK chip keeps its green in light and dark themes", async () => {
  await withPage(1440, async (page) => {
    for (const theme of ["light", "dark"]) {
      await page.locator("body").evaluate((body, theme) => {
        body.dataset.theme = theme;
      }, theme);
      const colours = await page
        .locator('.k2-chip[data-status="ok"]:not([data-quiet]) .k2-dot')
        .first()
        .evaluate((dot) => {
          const probe = document.createElement("span");
          probe.style.background = "var(--k2-ok-dot)";
          dot.parentElement!.append(probe);
          const green = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { dot: getComputedStyle(dot).backgroundColor, green };
        });
      expect(colours.dot).toBe(colours.green);
    }
  });
});

test("the OK dot stays neutral in light and dark themes", async () => {
  await withPage(1440, async (page) => {
    for (const theme of ["light", "dark"]) {
      await page.locator("body").evaluate((body, theme) => {
        body.dataset.theme = theme;
      }, theme);
      const colours = await page
        .locator('.k2-chip[data-quiet][data-status="ok"] .k2-dot')
        .first()
        .evaluate((dot) => {
          const probe = document.createElement("span");
          probe.style.background = "var(--k2-n400)";
          dot.parentElement!.append(probe);
          const neutral = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { dot: getComputedStyle(dot).backgroundColor, neutral };
        });
      expect(colours.dot).toBe(colours.neutral);
    }
  });
});
