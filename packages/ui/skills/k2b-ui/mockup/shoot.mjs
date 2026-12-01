// Screenshot a v2 mockup at every width and state, after its fonts have loaded.
// Usage: node shoot.mjs <mockup.html> <out-dir> [--states default,empty,loading,failed,worst,detail] [--widths 390,1440]
//        [--dark] [--name screen]
// Each state is the page's #hash (one word, such as #detail for the open detail on the phone). A state written as
// label=hash (`01-list=default`) names its images by the label, for numbered frames in a review gallery.
// Needs Playwright with Chromium, pinned so every agent sees the same rendering
// (`npm i -D playwright@1.65.1 && npx playwright install chromium`). It stops when a font did not load and warns
// when the lines have no rhythm, row baselines drift or a row mixes more than two type styles. Writes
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
        // rhythm (references/gold.md, point 6): in a list, the group heads (marked data-v2="ListGroup") must part with a
        // visibly stronger line than its rows (data-v2="Row") and have clearly more air above them. Colours go through a
        // canvas, composited on the list's surface, so oklab(), color() and alpha count as they are seen.
        const rhythm = await page.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          const surfaceOf = (element) => {
            for (let node = element; node; node = node.parentElement) {
              const background = getComputedStyle(node).backgroundColor;
              if (background && !/rgba?\(0, 0, 0, 0\)|transparent/.test(background)) return background;
            }
            return "#fff";
          };
          const seen = (colour, surface) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = surface;
            context.fillRect(0, 0, 1, 1);
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
            const lum = [r, g, b].map((v) => v / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
            const line = 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2];
            context.fillStyle = surface;
            context.fillRect(0, 0, 1, 1);
            const [sr, sg, sb] = context.getImageData(0, 0, 1, 1).data;
            const slum = [sr, sg, sb].map((v) => v / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
            const back = 0.2126 * slum[0] + 0.7152 * slum[1] + 0.0722 * slum[2];
            return (Math.max(line, back) + 0.05) / (Math.min(line, back) + 0.05);
          };
          const findings = [];
          const lists = new Set([...document.querySelectorAll('[data-v2^="ListGroup"]')].map((head) => head.parentElement));
          for (const list of lists) {
            if (!list.checkVisibility()) continue;
            const surface = surfaceOf(list);
            const read = (selector) =>
              [...list.querySelectorAll(`:scope > ${selector}`)]
                .filter((element) => element.checkVisibility())
                .map((element) => {
                  const style = getComputedStyle(element);
                  const lined = Number.parseFloat(style.borderTopWidth) >= 0.5 && style.borderTopStyle !== "none";
                  return { weight: lined ? seen(style.borderTopColor, surface) : null, air: Number.parseFloat(style.paddingTop) };
                });
            const heads = read('[data-v2^="ListGroup"]');
            const rows = read('[data-v2^="Row"]');
            if (!heads.length || !rows.length) continue;
            const name = list.id || list.className || list.tagName.toLowerCase();
            const headWeight = Math.min(...heads.map((h) => h.weight).filter((w) => w !== null));
            const rowWeight = Math.max(...rows.map((r) => r.weight).filter((w) => w !== null));
            if (Number.isFinite(headWeight) && Number.isFinite(rowWeight) && headWeight - rowWeight < 0.12)
              findings.push(
                `in "${name}" the group heads do not part with a visibly stronger line than the rows; heads take the clear line (--k2-line), rows the quiet one (--k2-line-subtle)`,
              );
            const headAir = Math.max(...heads.map((h) => h.air));
            const rowAir = Math.max(...rows.map((r) => r.air));
            if (headAir < 1.5 * rowAir)
              findings.push(`in "${name}" a group head has hardly more air above it than a row; give it clearly more (16 px against 9 px)`);
          }
          return findings;
        });
        for (const finding of rhythm) console.warn(`${label} ${width}: rhythm: ${finding}`);
        // Row type (look.md rule 4): compare actual baselines, not the top of differently sized font boxes. Each
        // text run gets a temporary inline wrapper with a zero-size baseline probe. It preserves an anonymous flex
        // text item's role too. A probe's bottom edge IS its baseline; no canvas ascent estimate is needed. Runs
        // that wrap are skipped; separate lines in a list are compared within their overlapping line-box bands.
        const rowType = await page.evaluate(() => {
          const findings = [];
          const canvas = document.createElement("canvas");
          const context = canvas.getContext("2d", { willReadFrequently: true });
          const colourBucket = (colour) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = colour;
            context.fillRect(0, 0, 1, 1);
            const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
            // Neutral inks remain distinct: quiet/subtle is an accent, not another spelling of normal. Coloured
            // inks share a hue bucket, so equivalent CSS colour syntaxes and tiny rounding differences agree.
            const max = Math.max(r, g, b),
              min = Math.min(r, g, b);
            if (max - min < 20) return `neutral-${Math.round((r + g + b) / 3 / 24)}`;
            let hue = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
            hue = (hue * 60 + 360) % 360;
            return `hue-${Math.round(hue / 30) % 12}`;
          };
          for (const row of document.querySelectorAll('[data-v2^="Row"], table tr')) {
            if (!row.checkVisibility({ visibilityProperty: true }) || row.closest("thead, tfoot")) continue;
            const runs = [];
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            for (const node of nodes) {
              const parent = node.parentElement;
              if (
                !node.textContent.trim() ||
                !parent.checkVisibility({ visibilityProperty: true }) ||
                parent.closest('svg, .ti, .mk, .av, [aria-hidden="true"], [data-v2^="Mark"], [data-v2^="Avatar"]')
              )
                continue;
              // Nested rows belong to themselves, never to an outer row as well.
              if (parent.closest('[data-v2^="Row"], tr') !== row) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
              if (rects.length !== 1) continue;
              const rect = rects[0];
              const style = getComputedStyle(parent);
              const wrapper = document.createElement("span");
              const probe = document.createElement("span");
              probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
              node.replaceWith(wrapper);
              wrapper.append(node, probe);
              const baseline = probe.getBoundingClientRect().top;
              wrapper.replaceWith(node);
              runs.push({
                top: rect.top,
                bottom: rect.bottom,
                baseline,
                style: [style.fontFamily, style.fontSize, style.fontWeight, colourBucket(style.color)].join("|"),
              });
            }
            if (runs.length < 2) continue;
            const name = row.id || row.textContent.trim().replace(/\s+/g, " ").slice(0, 70);
            const lines = [];
            for (const run of runs.sort((a, b) => a.top - b.top)) {
              // Compare the intersection, not a transitive chain: the bottom of a large font on line one must not
              // join the small font on line two. Font-size differences on the same line still overlap.
              let line = lines.find((line) => Math.min(line.bottom, run.bottom) - Math.max(line.top, run.top) > 1);
              if (!line) {
                line = { top: run.top, bottom: run.bottom, baselines: [] };
                lines.push(line);
              }
              line.top = Math.max(line.top, run.top);
              line.bottom = Math.min(line.bottom, run.bottom);
              line.baselines.push(run.baseline);
            }
            const spread = Math.max(...lines.map((line) => Math.max(...line.baselines) - Math.min(...line.baselines)));
            if (spread > 1)
              findings.push(
                `in "${name}" text baselines differ by ${spread.toFixed(2)} px; share one baseline per line and centre icons on its text`,
              );
            const styles = new Set(runs.map((run) => run.style));
            if (styles.size > 2)
              findings.push(
                `in "${name}" ${styles.size} type styles; use normal plus one accent by colour OR weight (quiet counts too), row-font codes and same-size units`,
              );
          }
          return findings;
        });
        for (const finding of rowType) console.warn(`${label} ${width}: row type: ${finding}`);
        await page.screenshot({ path: `${out}/${label}-${theme}-${width}.png` });
      }
      await page.close();
    }
} finally {
  await browser.close();
}
if (failed) process.exit(1);
