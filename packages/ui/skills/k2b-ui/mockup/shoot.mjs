// Screenshot a v2 mockup at every width and state, after its fonts have loaded.
// Usage: node shoot.mjs <mockup.html> <out-dir> [--states default,empty,loading,failed,worst,detail] [--widths 390,1440]
//        [--dark] [--name screen]
// Each state is the page's #hash (one word, such as #detail for the open detail on the phone). A state written as
// label=hash (`01-list=default`) names its images by the label, for numbered frames in a review gallery.
// Needs Playwright with Chromium, pinned so every agent sees the same rendering
// (`npm i -D playwright@1.65.1 && npx playwright install chromium`). Writes
// <name>-<state>-<theme>-<width>.png (or <label>-<theme>-<width>.png), the naming a review gallery groups by theme and
// width.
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
const widths = (option("--widths") ?? "390,1024,1440,1920").split(",").map(Number);
mkdirSync(out, { recursive: true });

let failed = false;
const browser = await chromium.launch();
try {
  for (const theme of themes)
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
      for (const entry of states) {
        const [label, state] = entry.includes("=") ? entry.split("=") : [`${name}-${entry}`, entry];
        // a fresh page per state: a state that changed the page must not leak into the next one
        await page.goto("about:blank");
        await page.goto(`${pathToFileURL(resolve(file)).href}#${state}`);
        await page.evaluate(async (dark) => {
          if (dark) document.body.dataset.theme = "dark";
          await document.fonts.ready;
        }, theme === "dark");
        // a frame in a fallback font measures differently: a family must have a face that really loaded (checking
        // `document.fonts.check` alone passes for a family nobody declared)
        const missing = await page.evaluate(async () => {
          const needed = [
            ['13px "IBM Plex Sans"', "IBM Plex Sans"],
            ['12px "IBM Plex Mono"', "IBM Plex Mono"],
            ["16px tabler-icons", "tabler-icons"],
          ];
          await Promise.all(needed.map(([font]) => document.fonts.load(font).catch(() => [])));
          const loaded = new Set(
            [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replace(/["']/g, "")),
          );
          return needed.map(([, family]) => family).filter((family) => !loaded.has(family));
        });
        if (missing.length) {
          console.error(`${label} ${width}: not loaded: ${missing.join(", ")}; check the font links. No image taken.`);
          failed = true;
          continue;
        }
        await page.screenshot({ path: `${out}/${label}-${theme}-${width}.png` });
      }
      await page.close();
    }
} finally {
  await browser.close();
}
if (failed) process.exit(1);
