// Screenshot a v2 mockup at every width and state, after its fonts have loaded.
// Usage: node shoot.mjs <mockup.html> <out-dir> [--states default,empty,loading,failed,worst] [--dark] [--name screen]
// Needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`). Writes
// <name>-<state>-<theme>-<width>.png, the naming a review gallery groups by theme and width.
import { mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const [file, out, ...rest] = process.argv.slice(2);
if (!file || !out) {
  console.error("usage: node shoot.mjs <mockup.html> <out-dir> [--states a,b] [--dark] [--name screen]");
  process.exit(2);
}
const option = (name) => {
  const index = rest.indexOf(name);
  return index === -1 ? undefined : rest[index + 1];
};
const states = (option("--states") ?? "default").split(",");
const themes = rest.includes("--dark") ? ["light", "dark"] : ["light"];
const name = option("--name") ?? basename(file, ".html");
const widths = [390, 1024, 1440, 1920];
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
try {
  for (const theme of themes)
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
      for (const state of states) {
        await page.goto(`${pathToFileURL(resolve(file)).href}#${state}`);
        await page.evaluate(async (dark) => {
          if (dark) document.body.dataset.theme = "dark";
          await document.fonts.ready;
        }, theme === "dark");
        // a frame that still uses a fallback font measures differently: say so instead of shooting it
        const missing = await page.evaluate(() => !document.fonts.check('13px "IBM Plex Sans"'));
        if (missing) console.warn(`${name} ${state} ${width}: IBM Plex Sans did not load; check the plex.css link`);
        await page.screenshot({ path: `${out}/${name}-${state}-${theme}-${width}.png` });
      }
      await page.close();
    }
} finally {
  await browser.close();
}
