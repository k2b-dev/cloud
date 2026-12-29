import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { BelowScene } from "../../test/v2-pane-below.client";
import { measureV2Layout } from "./testing";

// The row under a column (`Pane below`) beside everything that floats or stands fixed at the bottom: nothing covers it.

/** `CLOUD_PANE_BELOW_SHOTS=<dir>` also saves a picture of each combination. */
const shots = process.env.CLOUD_PANE_BELOW_SHOTS;
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const page = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
/** The room of a phone's home indicator, which no browser here has. */
const HOME = 34;

// Every combination is a page of its own.
setDefaultTimeout(60_000);
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-pane-below.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const flags = [true, false];
const scenes: BelowScene[] = ([undefined, "plain", "fixed"] as const).flatMap((foot) =>
  flags.flatMap((unsaved) => flags.flatMap((chosen) => flags.map((primary) => ({ foot, unsaved, chosen, primary })))),
);

for (const [width, height, home] of [
  [1440, 900, 0],
  [390, 844, 0],
  [390, 844, HOME],
  [390, 360, HOME],
] as const)
  test(`nothing covers the row below at ${width} × ${height} with ${home} px for a home indicator`, async () => {
    const phone = width < 1024;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
    try {
      const covered: string[] = [];
      const styles = css.replace(/env\(safe-area-inset-bottom(?:, 0px)?\)/g, `${home}px`);
      const check = async (scene: BelowScene) => {
        const name = Object.entries(scene)
          .flatMap(([key, on]) => (on ? [typeof on === "string" ? `${key}-${on}` : key] : []))
          .join("-");
        const tab = await context.newPage();
        const errors = pageErrors(tab);
        await tab.setContent(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style><style>${page}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await tab.evaluate((now) => Object.assign(window, { __belowScene: now }), scene);
        await tab.addScriptTag({ content: client });
        await tab.waitForFunction(() => window.__belowMounted === true);
        await settled(tab);
        const over = (room: number) => {
          const row = document.querySelector('[data-slot="below"] > .k2-bar')!;
          const box = row.getBoundingClientRect();
          // Not in the corners, which are round on a wide screen.
          const points = [24, box.width / 4, box.width / 2, (box.width * 3) / 4, box.width - 24].flatMap((x) =>
            [2, box.height / 2, box.height - 2].map((y) => [box.left + x, box.top + y] as const),
          );
          const cover = points.map(([x, y]) => document.elementFromPoint(x, y)).find((element) => !element || !row.contains(element));
          if (cover !== undefined)
            return `covered by ${cover ? `<${cover.localName} class="${cover.className}">` : "the edge of the window"}`;
          return box.bottom > innerHeight - room + 0.5 ? "in the room of the home indicator" : null;
        };
        const found = [await tab.evaluate(over, home)];
        if (shots) await tab.screenshot({ path: `${shots}/below-${width}x${height}-${home}-${name || "alone"}.png` });
        await tab.evaluate(() => window.__belowToast());
        await tab.locator(".k2-toast").waitFor();
        await settled(tab);
        found.push(await tab.evaluate(over, home));
        if (shots) await tab.screenshot({ path: `${shots}/below-${width}x${height}-${home}-${name || "alone"}-toast.png` });
        for (const [index, problem] of found.entries())
          if (problem) covered.push(`${name || "alone"}${index ? " with a toast" : ""}: ${problem}`);
        // Where the edge of the column cuts the list, the line of a row may stand beside the line of the slot.
        const { problems } = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect(problems.filter((problem) => !/^(double line|near lines): div\.k2-row /.test(problem))).toEqual([]);
        expect(errors).toEqual([]);
        await tab.close();
      };
      for (let first = 0; first < scenes.length; first += 4) await Promise.all(scenes.slice(first, first + 4).map(check));
      expect(covered).toEqual([]);
    } finally {
      await context.close();
    }
  });
