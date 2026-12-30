// Screenshot a v2 mockup at every width and state, after its fonts have loaded.
// Usage: node shoot.mjs <mockup.html> <out-dir> [--states default,empty,loading,failed,worst,detail] [--widths 390,1440]
//        [--dark] [--name screen] [--browser chromium|webkit] [--endpoint ws-url]
// Each state is the page's #hash (such as #detail or #worst-detail). A state written as
// label=hash (`01-list=default`) names its images by the label, for numbered frames in a review gallery.
// Use the project's pinned Playwright and matching browser binaries for both sides.
// Test infrastructure can select WebKit and connect to a Playwright server; files are served over loopback HTTP.
// It stops when a font did not load and warns
// when lines have no rhythm, row type drifts, nav names repeat, table rows have amount chips, phone heads stack,
// threads open away from their newest entry, a floating primary covers an open surface, links nest in linked rows,
// overview chevrons point at content on the same page, later-load geometry differs, row titles split a word that
// fits, record names clip, row columns stack, or marked drawer/standalone frames lose create or navigation. Writes
// <name>-<state>-<theme>-<width>.png (or <label>-<theme>-<width>.png), the naming a review gallery groups by theme and
// width.
import { mkdirSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { chromium, webkit } from "playwright";

const [file, out, ...rest] = process.argv.slice(2);
const usage = () => {
  console.error(
    "usage: node shoot.mjs <mockup.html> <out-dir> [--states a,b] [--widths 390,1440] [--dark] [--name screen] [--browser chromium|webkit] [--endpoint ws-url]",
  );
  process.exit(2);
};
if (!file || !out) usage();
const option = (name) => {
  const index = rest.indexOf(name);
  return index === -1 ? undefined : rest[index + 1];
};
const states = (option("--states") ?? "default").split(",");
const themes = rest.includes("--dark") ? ["light", "dark"] : ["light"];
const name = option("--name") ?? basename(file, ".html");
const widths = (option("--widths") ?? "390,1024,1440,1920").split(",").map(Number);
const browserName = option("--browser") ?? "chromium";
if ((rest.includes("--browser") && !option("--browser")) || !["chromium", "webkit"].includes(browserName)) usage();
const endpoint = option("--endpoint");
if (rest.includes("--endpoint") && (!endpoint || endpoint.startsWith("--"))) usage();
mkdirSync(out, { recursive: true });

const root = await realpath(dirname(resolve(file)));
const insideRoot = (path) => {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
};
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const server = createServer(async (request, response) => {
  if (!["GET", "HEAD"].includes(request.method)) {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    const path = resolve(root, `.${pathname}`);
    if (!insideRoot(path)) {
      response.writeHead(403).end();
      return;
    }
    const target = await realpath(path);
    if (!insideRoot(target)) {
      response.writeHead(403).end();
      return;
    }
    if (!(await stat(target)).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const body = await readFile(target);
    response.writeHead(200, { "Content-Type": contentTypes[extname(target)] ?? "application/octet-stream" });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch (error) {
    response.writeHead(error instanceof URIError ? 400 : 404).end();
  }
});
let failed = false;
let browser;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/${encodeURIComponent(basename(file))}`;
  const engine = browserName === "webkit" ? webkit : chromium;
  browser = endpoint ? await engine.connect(endpoint) : await engine.launch();
  for (const theme of themes)
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
      const layouts = new Map();
      const geometryLayouts = new Map();
      const moreLayouts = new Map();
      for (const entry of states) {
        const [label, state] = entry.includes("=") ? entry.split("=") : [`${name}-${entry}`, entry];
        // a fresh page per state: a state that changed the page must not leak into the next one
        await page.goto("about:blank");
        await page.goto(`${url}#${state}`);
        await page.evaluate(async (dark) => {
          if (dark) document.body.dataset.theme = "dark";
          await document.fonts.ready;
        }, theme === "dark");
        // a frame in a fallback font measures differently: a family must have a face that really loaded (checking
        // `document.fonts.check` alone passes for a family nobody declared)
        const missing = await page.evaluate(async () => {
          // the faces the page's own v2 tokens name first; a generic family (older versions: ui-monospace) loads nothing
          const tokens = getComputedStyle(document.querySelector(".k2-ui") ?? document.body);
          const named = ["--k2-font", "--k2-font-mono"]
            .map((token) => tokens.getPropertyValue(token).split(",")[0].trim())
            .filter((family) => /^["']/.test(family))
            .map((family) => family.replace(/["']/g, ""));
          const needed = [...named.map((family) => [`13px "${family}"`, family]), ["16px tabler-icons", "tabler-icons"]];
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
        // Let font-dependent mockup fitting and its resulting layout finish before reading geometry.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        // Explicit mockup roles; absence is not evidence that a screen has these contracts.
        const rowAndHead = await page.evaluate(() => {
          const findings = [];
          const marked = (part, root = document) => [...root.querySelectorAll(`[data-v2="${part}"], [data-v2^="${part} "]`)];
          const visible = (element) =>
            element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !element.closest('[aria-hidden="true"]');
          const segmenter = new Intl.Segmenter(document.documentElement.lang || undefined, { granularity: "word" });
          const textRanges = (element, wordsOnly = false) => {
            const ranges = [];
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              if (!visible(node.parentElement)) continue;
              const segments = wordsOnly
                ? [...segmenter.segment(node.textContent)].filter((segment) => segment.isWordLike)
                : [{ index: 0, segment: node.textContent }];
              for (const segment of segments) {
                const range = document.createRange();
                range.setStart(node, segment.index);
                range.setEnd(node, segment.index + segment.segment.length);
                ranges.push(range);
              }
            }
            return ranges;
          };
          for (const title of marked("Row.Title").filter(visible)) {
            // Titles have no line limit: they wrap between words. Only a word wider than the whole line may wrap inside.
            let line = title;
            while (!line.clientWidth && line.parentElement) line = line.parentElement;
            const lineStyle = getComputedStyle(line);
            const room = line.clientWidth - Number.parseFloat(lineStyle.paddingLeft) - Number.parseFloat(lineStyle.paddingRight);
            const words = textRanges(title, true).map((range) => [...range.getClientRects()].filter((rect) => rect.width && rect.height));
            const split = words.some(
              (rects) =>
                rects.some((rect) => Math.abs(rect.top - rects[0].top) > 1) && rects.reduce((sum, rect) => sum + rect.width, 0) <= room,
            );
            if (split) findings.push("row title: breaks inside a word; keep word boundaries");
          }
          for (const name of marked("RecordHead.Name").filter(visible)) {
            const box = name.getBoundingClientRect();
            const rects = textRanges(name).flatMap((range) => [...range.getClientRects()]);
            if (
              name.scrollWidth > name.clientWidth + 1 ||
              name.scrollHeight > name.clientHeight + 1 ||
              rects.some((rect) => rect.right > box.right + 1 || rect.bottom > box.bottom + 1)
            )
              findings.push("record name: clipped; wrap the complete name on desktop and phone");
          }
          for (const row of marked("Row").filter(visible)) {
            const amount = marked("Row.Amount", row).find(visible);
            const action = marked("Row.Action", row).find(visible);
            if (!amount || !action) continue;
            const a = amount.getBoundingClientRect();
            const b = action.getBoundingClientRect();
            if (Math.min(a.bottom, b.bottom) <= Math.max(a.top, b.top) || Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1)
              findings.push("row columns: amount and action must stay beside each other in separate columns");
          }
          for (const workspace of marked("Workspace").filter(visible)) {
            const heads = marked("Bar", workspace).filter((head) => head.dataset.v2.split(" ").includes("head") && visible(head));
            const inHead = (part) =>
              heads.some((head) =>
                marked(part, head).some((element) => {
                  if (!visible(element)) return false;
                  const a = element.getBoundingClientRect();
                  const b = head.getBoundingClientRect();
                  return (
                    a.width && a.height && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1
                  );
                }),
              );
            if (
              innerWidth >= 1024 &&
              innerWidth < 1280 &&
              marked("Nav", workspace).some((nav) => nav.dataset.v2.split(" ").includes("drawer")) &&
              !inHead("Nav.Primary")
            )
              findings.push("drawer create: no visible create action in the head row");
            if (
              innerWidth < 1024 &&
              workspace.dataset.v2.split(" ").includes("standalone") &&
              (!inHead("Nav.Toggle") || !marked("Sheet", workspace).some((sheet) => sheet.dataset.v2.split(" ").includes("navigation")))
            )
              findings.push("standalone navigation: missing visible head menu or navigation sheet");
          }
          return findings;
        });
        for (const finding of rowAndHead) console.warn(`${label} ${width}: ${finding}`);
        // Rows of several fields (recipes/row-box.tsx): its states, lines and corners.
        const rowBoxes = await page.evaluate(() => {
          const findings = new Set();
          const near = (a, b) => Math.abs(a - b) <= 1.1;
          const px = Number.parseFloat;
          for (const editor of document.querySelectorAll('[data-v2="RowBox"], [data-v2^="RowBox "]')) {
            for (const row of editor.querySelectorAll(".k2-rowbox-row")) {
              const line = getComputedStyle(row);
              if (px(line.borderTopWidth) + px(line.borderBottomWidth) > 0) findings.add("a line between rows; space parts them");
              const box = row.querySelector(".k2-rowbox-box");
              if (!box) continue;
              if (box.hasAttribute("data-state") || row.hasAttribute("data-state"))
                findings.add("a state on the box or row; it stands on its cell");
              const at = box.getBoundingClientRect();
              const frame = getComputedStyle(box);
              const radius = px(frame.borderTopLeftRadius) - px(frame.borderTopWidth);
              for (const cell of box.querySelectorAll(".k2-rowbox-c")) {
                const area = cell.getBoundingClientRect();
                if (!area.width) continue;
                const style = getComputedStyle(cell);
                const corners = [
                  [near(area.left, at.left + 1) && near(area.top, at.top + 1), style.borderTopLeftRadius],
                  [near(area.right, at.right - 1) && near(area.top, at.top + 1), style.borderTopRightRadius],
                  [near(area.left, at.left + 1) && near(area.bottom, at.bottom - 1), style.borderBottomLeftRadius],
                  [near(area.right, at.right - 1) && near(area.bottom, at.bottom - 1), style.borderBottomRightRadius],
                ];
                if (corners.some(([there, own]) => there && Math.abs(px(own) - radius) > 0.5))
                  findings.add(`a corner cell without the box's inner radius of ${radius} px; its edge is cut`);
              }
            }
          }
          return [...findings];
        });
        for (const finding of rowBoxes) console.warn(`${label} ${width}: row box: ${finding}`);
        // Mockup roles, not library APIs; see references/mockups.md. Inspect initial positions after fonts have
        // loaded, before the measurement probes can change the DOM. All findings stay non-fatal.
        const threadAndOverlays = await page.evaluate(() => {
          const findings = [];
          const visible = (element) =>
            element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && element.getAttribute("aria-hidden") !== "true";
          const threadMark = '[data-v2="Thread"], [data-v2^="Thread "]';
          const scrollMark = '[data-v2="Thread.Scroll"], [data-v2^="Thread.Scroll "]';
          const threads = [
            ...document.querySelectorAll(threadMark),
            ...[...document.querySelectorAll(scrollMark)].filter((element) => !element.closest(threadMark)),
          ];
          for (const thread of threads) {
            const scroll = thread.querySelector(scrollMark) ?? thread;
            if (!visible(scroll) || !scroll.clientHeight) continue;
            const reverse = getComputedStyle(scroll).flexDirection === "column-reverse";
            const distance = reverse ? Math.abs(scroll.scrollTop) : scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
            const newest = [...scroll.querySelectorAll('[data-v2="Thread.Entry"], [data-v2^="Thread.Entry "]')].at(-1);
            const frame = scroll.getBoundingClientRect();
            const entry = newest?.getBoundingClientRect();
            const bottom = frame.top + scroll.clientTop + scroll.clientHeight - Number.parseFloat(getComputedStyle(scroll).paddingBottom);
            const newestAtBottom =
              newest &&
              visible(newest) &&
              entry.top >= frame.top + scroll.clientTop - 2 &&
              entry.left >= frame.left - 2 &&
              entry.right <= frame.right + 2 &&
              Math.abs(entry.bottom - bottom) <= 2;
            if (distance > 2 && !newestAtBottom)
              findings.push(
                `thread: opens away from the newest entry (${distance.toFixed(1)} px from bottom); open at the bottom and follow arrivals unless the reader scrolls up`,
              );
          }
          const surfaces = [
            ...document.querySelectorAll('[data-v2^="Sheet"], [data-v2^="Dialog"], dialog[open], [data-v2^="Thread.Composer"]'),
          ].filter(visible);
          for (const action of document.querySelectorAll('[data-v2*="primary"], .fab, [data-v2="FAB"]')) {
            if (!visible(action)) continue;
            const style = getComputedStyle(action);
            if (!["fixed", "absolute"].includes(style.position)) continue;
            const a = action.getBoundingClientRect();
            if (!a.width || !a.height) continue;
            if (
              surfaces.some((surface) => {
                // A dialog's own footer action belongs to it; this guard concerns floating actions from the page.
                if (surface.contains(action)) return false;
                const b = surface.getBoundingClientRect();
                return (
                  b.width &&
                  b.height &&
                  Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
                  Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
                );
              })
            )
              findings.push(
                "floating action: overlaps an open sheet or dialog or a thread composer; hide or move the page's floating action while that surface is open",
              );
          }
          return findings;
        });
        for (const finding of threadAndOverlays) console.warn(`${label} ${width}: ${finding}`);
        // Content links (look.md): one destination per linked row, and no overview chevron to content already here.
        const links = await page.evaluate(() => {
          const findings = [];
          const visible = (element) =>
            element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !element.closest('[aria-hidden="true"]');
          const rowMark = '[data-v2="Row"], [data-v2^="Row "]';
          const destination = (element) => element.getAttribute("href") ?? element.dataset.href;
          const navigation = (element) =>
            element.matches('a[href], [role="link"]') ||
            (element.matches('button, [role="button"]') &&
              (destination(element) ||
                /(?:^|\s)href=/.test(element.dataset.v2 ?? "") ||
                /(?:location\s*(?:\.|=)|window\.open\s*\()/.test(element.getAttribute("onclick") ?? "")));
          const stretched = (element, row) => {
            if (element.matches('.k2-row-open, [data-v2="Row.Link"], [data-v2^="Row.Link "]')) return true;
            const frame = row.getBoundingClientRect();
            const rect = element.getBoundingClientRect();
            const covers =
              getComputedStyle(element).position === "absolute" &&
              rect.left <= frame.left + 1 &&
              rect.right >= frame.right - 1 &&
              rect.top <= frame.top + 1 &&
              rect.bottom >= frame.bottom - 1;
            return (
              covers ||
              ["::before", "::after"].some((pseudo) => {
                const style = getComputedStyle(element, pseudo);
                return (
                  !["none", "normal"].includes(style.content) &&
                  style.position === "absolute" &&
                  [style.top, style.right, style.bottom, style.left].every((edge) => edge === "0px")
                );
              })
            );
          };
          for (const row of document.querySelectorAll(rowMark)) {
            if (!visible(row)) continue;
            const controls = [...row.querySelectorAll('a[href], [role="link"], button, [role="button"]')].filter(
              (element) => element.closest(rowMark) === row && visible(element) && navigation(element),
            );
            const ancestor = row.closest('a[href], [role="link"]');
            const whole = controls.find((element) => stretched(element, row));
            if (!ancestor && !whole && !destination(row) && !/(?:^|\s)href=/.test(row.dataset.v2)) continue;
            for (const control of controls) {
              if (control === whole) continue;
              findings.push(`link inside a linked row: "${control.textContent.trim().replace(/\s+/g, " ")}"; the row is the link`);
            }
          }
          for (const link of document.querySelectorAll('a[href], [role="link"][href], [role="link"][data-href]')) {
            if (!visible(link)) continue;
            const text = link.textContent.trim();
            if (!text.endsWith("›") && !(link.closest('[data-v2*="Figure"]') && text.includes("›"))) continue;
            const href = destination(link);
            if (!href?.startsWith("#") || href.length < 2) continue;
            let id;
            try {
              id = decodeURIComponent(href.slice(1));
            } catch {
              continue;
            }
            if (document.getElementById(id))
              findings.push(`overview chevron points to a same-page target: "${href}"; leave the number plain while its content is here`);
          }
          return findings;
        });
        for (const finding of links) console.warn(`${label} ${width}: links: ${finding}`);
        // rhythm (references/gold.md, point 6): in a list, the group heads (marked data-v2="ListGroup") must part with a
        // visibly stronger line than its rows (data-v2="Row"), text-edge ratios and equal head heights. Colours go through a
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
          const visible = (element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
          // Range boxes describe the rendered text, including wrapped and bidi lines. Ignore non-text marks and
          // hidden loading placeholders; do not infer text edges from a row's padding or its element box.
          const textEdges = (element) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            const boxes = [];
            while (walker.nextNode()) {
              const node = walker.currentNode;
              const parent = node.parentElement;
              if (
                !node.textContent.trim() ||
                !visible(parent) ||
                parent.closest('svg, .ti, .mk, .av, .sr, .k2-hidden-text, [aria-hidden="true"], [data-v2^="Mark"], [data-v2^="Avatar"]')
              )
                continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              boxes.push(...[...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0));
            }
            return boxes.length ? { top: Math.min(...boxes.map((r) => r.top)), bottom: Math.max(...boxes.map((r) => r.bottom)) } : null;
          };
          const lists = new Set([...document.querySelectorAll('[data-v2^="ListGroup"]')].map((head) => head.parentElement));
          for (const list of lists) {
            if (!visible(list)) continue;
            const surface = surfaceOf(list);
            const read = (selector) =>
              [...list.querySelectorAll(`:scope > ${selector}`)].filter(visible).map((element) => {
                const style = getComputedStyle(element);
                const lined = Number.parseFloat(style.borderTopWidth) >= 0.5 && style.borderTopStyle !== "none";
                return {
                  element,
                  weight: lined ? seen(style.borderTopColor, surface) : null,
                  text: textEdges(element),
                  height: element.getBoundingClientRect().height,
                };
              });
            const heads = read('[data-v2^="ListGroup"]');
            const rows = read(':is([data-v2="Row"], [data-v2^="Row "])');
            if (!heads.length || !rows.length) continue;
            const name = list.id || list.className || list.tagName.toLowerCase();
            const headWeight = Math.min(...heads.map((h) => h.weight).filter((w) => w !== null));
            const rowWeight = Math.max(...rows.map((r) => r.weight).filter((w) => w !== null));
            if (Number.isFinite(headWeight) && Number.isFinite(rowWeight) && headWeight - rowWeight < 0.12)
              findings.push(
                `in "${name}" the group heads do not part with a visibly stronger line than the rows; heads take the clear line (--k2-line), rows the quiet one (--k2-line-subtle)`,
              );
            // The first ListGroup has a shorter inset than subsequent groups.
            const heights = heads.slice(heads[0].element === list.firstElementChild ? 1 : 0).map((head) => head.height);
            if (Math.max(...heights) - Math.min(...heights) > 1)
              findings.push(
                `in "${name}" group head heights differ by ${(Math.max(...heights) - Math.min(...heights)).toFixed(2)} px (${heights.map((height) => height.toFixed(2)).join(", ")}); keep one fixed height, with quiet text-link actions only`,
              );
            const byElement = new Map([...heads, ...rows].map((part) => [part.element, part]));
            const gaps = rows
              .flatMap((row) => {
                const next = byElement.get(row.element.nextElementSibling);
                return row.text && next?.text && next.element.dataset.v2.startsWith("Row") ? [next.text.top - row.text.bottom] : [];
              })
              .filter((gap) => gap > 0)
              .sort((a, b) => a - b);
            if (!gaps.length) continue;
            const middle = Math.floor(gaps.length / 2);
            const rowGap = gaps.length % 2 ? gaps[middle] : (gaps[middle - 1] + gaps[middle]) / 2;
            for (const head of heads) {
              if (!head.text) continue;
              const before = byElement.get(head.element.previousElementSibling);
              const after = byElement.get(head.element.nextElementSibling);
              const title = head.element.textContent.trim().replace(/\s+/g, " ").slice(0, 60);
              for (const [side, row, gap, limit] of [
                ["before", before, before?.text ? head.text.top - before.text.bottom : null, 1.5],
                ["after", after, after?.text ? after.text.top - head.text.bottom : null, 0.75],
              ]) {
                if (!row?.element.dataset.v2.startsWith("Row") || gap === null) continue;
                const ratio = gap / rowGap;
                if (side === "before" ? ratio < limit : ratio > limit)
                  findings.push(
                    `in "${name}" ${side} head "${title}" text gap ${gap.toFixed(2)} px / median row text gap ${rowGap.toFixed(2)} px = ${ratio.toFixed(2)}×; require ${side === "before" ? "≥" : "≤"} ${limit}×`,
                  );
              }
            }
          }
          return findings;
        });
        for (const finding of rhythm) console.warn(`${label} ${width}: rhythm: ${finding}`);
        // Row type (look.md rule 4): compare actual baselines, not the top of differently sized font boxes. Each
        // text run gets a temporary inline wrapper with a zero-size baseline probe. It preserves an anonymous flex
        // text item's role too. A probe's bottom edge IS its baseline; no canvas ascent estimate is needed. Runs
        // that wrap get one probe per physical line; separate lines are compared within their overlapping bands.
        const rowType = await page.evaluate(() => {
          const findings = [];
          // A row's dotted parts (Row.Title, Row.Amount) belong to it: they are no rows of their own.
          const rowMark = '[data-v2="Row"], [data-v2^="Row "]';
          const typeOf = (style) => [style.fontFamily, style.fontSize, style.fontWeight].join("|");
          // Table draws a row in three looks: the name in 500, a quiet second line, every other cell.
          const drawnByTable = (runs, nameCell) => {
            const probe = document.createElement("span");
            nameCell.append(probe);
            const look = (role, weight) => {
              probe.style.font = `var(--k2-t-${role})`;
              probe.style.fontWeight = weight;
              return typeOf(getComputedStyle(probe));
            };
            const [name, line, cell] = [look("row", 500), look("meta", 400), look("row", 400)];
            probe.remove();
            return runs.every((run) => run.style === cell || run.style === line || (run.style === name && run.cell === nameCell));
          };
          for (const row of document.querySelectorAll(`${rowMark}, table tr`)) {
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
                parent.closest(
                  'svg, .ti, .mk, .av, .sr, .k2-hidden-text, button, [role="button"], [aria-hidden="true"], [data-v2^="Mark"], [data-v2^="Avatar"]',
                )
              )
                continue;
              // A control's label is the control's (centred on the row, its own type), not the row's text.
              // Nested rows belong to themselves, never to an outer row as well.
              if (parent.closest(`${rowMark}, tr`) !== row) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
              if (!rects.length) continue;
              const style = getComputedStyle(parent);
              const text = node.textContent;
              // A wrapped or bidi run can have several rectangles. Find each physical line's last character,
              // so the baseline probe stays on that line rather than silently skipping the whole run.
              const parts = [];
              if (rects.length === 1) parts.push({ top: rects[0].top, bottom: rects[0].bottom, end: text.length });
              else
                for (let at = 0; at < text.length; at++) {
                  range.setStart(node, at);
                  range.setEnd(node, at + 1);
                  for (const rect of range.getClientRects()) {
                    if (!rect.width || !rect.height || !text[at].trim()) continue;
                    let part = parts.find((part) => Math.min(part.bottom, rect.bottom) - Math.max(part.top, rect.top) > 1);
                    if (!part) {
                      part = { top: rect.top, bottom: rect.bottom, end: at + 1 };
                      parts.push(part);
                    }
                    part.end = at + 1;
                  }
                }
              const wrapper = document.createElement("span");
              node.replaceWith(wrapper);
              wrapper.append(node);
              // Insert from the end: splitting the text leaves earlier offsets valid. Restore the original node
              // afterwards, including its identity; no wrapper, probe or changed layout survives the measurement.
              for (const part of parts.sort((a, b) => b.end - a.end)) {
                const probe = document.createElement("span");
                probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
                range.setStart(node, part.end);
                range.collapse(true);
                range.insertNode(probe);
                runs.push({
                  top: part.top,
                  bottom: part.bottom,
                  baseline: probe.getBoundingClientRect().top,
                  // A type style is family, size and weight; colour varies inside it.
                  style: typeOf(style),
                  cell: parent.closest('td, th, [data-v2^="Row.Title"]') ?? parent,
                });
                probe.remove();
              }
              node.textContent = text;
              wrapper.replaceWith(node);
            }
            if (runs.length < 2) continue;
            const name = row.id || row.textContent.trim().replace(/\s+/g, " ").slice(0, 70);
            const lines = [];
            const nameCell = runs[0].cell;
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
            // Same tolerance as v2/row-baseline.browser.test.ts: a one-pixel drift is already visible.
            if (spread > 0.5)
              findings.push(
                `in "${name}" text baselines differ by ${spread.toFixed(2)} px; share one baseline per line and centre icons on its text`,
              );
            const styles = new Set(runs.map((run) => run.style));
            const inTable = !!row.closest('table, [data-v2^="Table"]');
            if (styles.size > 2 && !(inTable && drawnByTable(runs, nameCell)))
              findings.push(
                `in "${name}" ${styles.size} type styles (family, size, weight); keep ${inTable ? "the three of a table: the name in the row font at 500, a quiet second line in meta, every other cell in the row font at 400" : "two"}: codes in the row font, units in its size, an accent by colour OR weight`,
              );
          }
          return findings;
        });
        for (const finding of rowType) console.warn(`${label} ${width}: row type: ${finding}`);
        // Large-app rules: roles follow references/mockups.md. Read hidden nav entries too: folding an entry
        // must not hide a duplicate name from this check. Counts and symbols are not part of an entry's name.
        const largeApp = await page.evaluate(() => {
          const findings = [];
          for (const count of document.querySelectorAll('[data-v2^="Nav.Count"]')) {
            if (count.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
              findings.push("visible navigation count. Move it to the active tab or list controls.");
          }
          for (const nav of document.querySelectorAll('[data-v2="Nav"], [data-v2^="Nav "]')) {
            const names = new Set();
            for (const entry of nav.querySelectorAll('[data-v2^="Nav.Item"]')) {
              if (entry.closest('[data-v2="Nav"], [data-v2^="Nav "]') !== nav) continue;
              const label = entry.querySelector('[data-v2="Nav.Label"]');
              const copy = (label ?? entry).cloneNode(true);
              for (const extra of copy.querySelectorAll('[data-v2^="Nav.Count"], [data-v2="Nav.Hint"], [aria-hidden="true"], .ti, svg'))
                extra.remove();
              const name = copy.textContent.trim().replace(/\s+/g, " ").toLowerCase();
              if (name && names.has(name)) findings.push(`repeated nav entry "${name}"; give every entry a unique name, also inside folds`);
              names.add(name);
            }
          }
          for (const chip of document.querySelectorAll('[data-v2^="Chip"]')) {
            if (!/(?:^|\s)amount(?:[=\s]|$)/.test(chip.dataset.v2) && chip.dataset.kind !== "amount") continue;
            const row = chip.closest('tr, [data-v2="Row"], [data-v2^="Row "]');
            const table = row?.closest('table, [data-v2^="Table"]');
            const directionLanguage = [chip, table].some((element) => /(?:^|\s)direction-language(?:\s|$)/.test(element?.dataset.v2 ?? ""));
            if (table && !directionLanguage)
              findings.push(
                'amount chip in a table row; default to a plain tabular number with sign, in the row font; approved money-direction language uses row type/weight and data-v2="Chip amount=out direction-language" or "Table direction-language"',
              );
          }
          if (innerWidth < 1024)
            for (const workspace of document.querySelectorAll('[data-v2="Workspace"], [data-v2^="Workspace "]')) {
              if (!workspace.checkVisibility()) continue;
              const panes = [...workspace.querySelectorAll('[data-v2^="Pane"], main, [role="main"]')].filter((pane) =>
                pane.checkVisibility(),
              );
              if (!panes.length) continue;
              const contentTop = Math.min(...panes.map((pane) => pane.getBoundingClientRect().top));
              const frame = workspace.getBoundingClientRect();
              // Marked Bars or full-width 44 px head rows, before any content pane. A wrapper and its child
              // represent one row; bars beside each other or inside content are not stacked head bars.
              const bars = [...workspace.querySelectorAll("*")].filter((element) => {
                if (!element.checkVisibility() || element.closest('[data-v2^="Pane"], main, [role="main"], [data-v2="Nav"]')) return false;
                if (element.closest('[data-v2="Workspace"], [data-v2^="Workspace "]') !== workspace) return false;
                const rect = element.getBoundingClientRect();
                return (
                  rect.top >= frame.top - 1 &&
                  rect.bottom <= contentTop + 1 &&
                  rect.width >= frame.width / 2 &&
                  (element.dataset.v2?.startsWith("Bar") || Math.abs(rect.height - 44) <= 1)
                );
              });
              const rows = bars.filter((bar) => !bars.some((other) => other !== bar && bar.contains(other)));
              if (
                rows.some((bar, index) =>
                  rows.slice(index + 1).some((other) => {
                    const a = bar.getBoundingClientRect();
                    const b = other.getBoundingClientRect();
                    return (
                      Math.min(a.bottom, b.bottom) <= Math.max(a.top, b.top) + 1 && Math.min(a.right, b.right) > Math.max(a.left, b.left)
                    );
                  }),
                )
              )
                findings.push("stacked phone head bars; menu, location and views share ONE 44 px head");
            }
          return findings;
        });
        for (const finding of largeApp) console.warn(`${label} ${width}: large app: ${finding}`);
        const stateWords = state.split("-");
        // Append loads preserve visible rows; empty reloads preserve the empty message. Explicit marks avoid
        // guessing from application text or CSS classes. These mockup roles are documented in mockups.md.
        const partial = await page.evaluate(() => {
          const rowMark = '[data-v2="Row"], [data-v2^="Row "]';
          // Decorative placeholders normally have aria-hidden; they still occupy visible geometry.
          const visible = (element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
          const measurable = (element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          };
          const empty = [...document.querySelectorAll('[data-v2-result="empty"]')].filter(
            (region) => region.closest('[data-v2-load="later"], [data-v2-load="more"]') && measurable(region),
          );
          return {
            emptyPlaceholders: empty.some((region) =>
              [...region.querySelectorAll('[data-v2-placeholder], [data-v2="Loading"], [data-v2^="Loading "]')].some(measurable),
            ),
            regions: [...document.querySelectorAll("[data-v2-anchor]")].filter(visible).map((region) => {
              const owner = region.closest('[data-v2^="Pane"]') ?? region;
              const frame = owner.getBoundingClientRect();
              return {
                id: region.dataset.v2Anchor,
                more: region.dataset.v2Load === "more",
                rows: [...region.querySelectorAll(rowMark)]
                  .filter((row) => row.closest("[data-v2-anchor]") === region && visible(row) && measurable(row))
                  .map((row) => {
                    const rect = row.getBoundingClientRect();
                    return {
                      key: row.dataset.v2RowKey,
                      placeholder: row.hasAttribute("data-v2-placeholder"),
                      x: rect.left - frame.left + owner.scrollLeft,
                      y: rect.top - frame.top + owner.scrollTop,
                      width: rect.width,
                      height: rect.height,
                    };
                  }),
              };
            }),
          };
        });
        if (partial.emptyPlaceholders) console.warn(`${label} ${width}: empty reload: row placeholders in an empty result; keep it empty`);
        if (stateWords.every((word) => ["default", "loading", "more", "detail"].includes(word))) {
          const mode = stateWords.includes("detail") ? "detail" : "list";
          const pending = stateWords.includes("loading");
          if (!pending || partial.regions.some((region) => region.more)) {
            moreLayouts.set(`${mode}-${pending ? "more" : "default"}`, partial.regions);
            const before = moreLayouts.get(`${mode}-default`);
            const during = moreLayouts.get(`${mode}-more`);
            for (const region of during?.filter((region) => region.more) ?? []) {
              const differences = [];
              const retained = region.rows.filter((row) => !row.placeholder);
              const placeholders = region.rows.filter((row) => row.placeholder);
              const firstPlaceholder = region.rows.findIndex((row) => row.placeholder);
              if (firstPlaceholder >= 0 && region.rows.slice(firstPlaceholder).some((row) => !row.placeholder))
                differences.push("placeholders must follow retained rows");
              if (placeholders.some((row) => retained.some((other) => row.y < other.y + other.height - 1)))
                differences.push("placeholder overlaps retained rows");
              const original = before?.find((other) => other.id === region.id);
              if (before && !original) differences.push(`missing loaded region ${region.id}`);
              if (original) {
                const keys = (rows) => rows.map((row) => row.key);
                const expected = keys(original.rows);
                const actual = keys(retained);
                if (
                  expected.some((key) => !key) ||
                  actual.some((key) => !key) ||
                  new Set(expected).size !== expected.length ||
                  new Set(actual).size !== actual.length ||
                  JSON.stringify(expected) !== JSON.stringify(actual)
                )
                  differences.push("retained row keys differ; keep every loaded row visible, in order, with a unique data-v2-row-key");
                for (const row of original.rows) {
                  const other = retained.find((other) => other.key === row.key);
                  if (!other) continue;
                  for (const field of ["x", "y", "width", "height"]) {
                    const delta = Math.abs(row[field] - other[field]);
                    if (delta > 1) differences.push(`row ${row.key} ${field} differs ${delta.toFixed(1)} px`);
                  }
                }
              }
              for (const difference of differences.slice(0, 5)) console.warn(`${label} ${width}: load-more geometry: ${difference}`);
            }
          }
        }
        if (stateWords.includes("loading")) {
          const loading = await page.evaluate(() => {
            const findings = [];
            const retained = '[data-v2-load="more"], [data-v2-result="empty"]';
            for (const pane of document.querySelectorAll('[data-v2^="Pane"]')) {
              if (!pane.checkVisibility() || pane.closest(retained)) continue;
              const visible = (element) =>
                element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !element.closest(retained);
              const heads = [...pane.querySelectorAll('[data-v2^="ListGroup"]')].filter(visible);
              const buttons = [...pane.querySelectorAll('button, [role="button"], a.btn, [data-v2^="Button"]')].filter(
                (button) => visible(button) && !button.matches('[data-v2="Nav.Toggle"], [data-v2="Nav.Primary"]'),
              );
              const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
              let text = "";
              while (walker.nextNode()) {
                const node = walker.currentNode;
                const parent = node.parentElement;
                // app and nav chrome, with the head's marked menu and create controls, stays outside the placeholders
                const chrome = 'svg, .ti, .sr, [data-v2="Nav"], [data-v2^="Nav "], [data-v2="Nav.Toggle"], [data-v2="Nav.Primary"]';
                if (!node.textContent.trim() || !visible(parent) || parent.closest(chrome)) continue;
                const colour = getComputedStyle(parent).color;
                if (colour === "transparent" || (colour.startsWith("rgba(") && /,\s*0\)$/.test(colour)) || /\/\s*0\)$/.test(colour))
                  continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                if ([...range.getClientRects()].some((rect) => rect.width > 1 && rect.height > 1)) {
                  text = node.textContent.trim().slice(0, 60);
                  break;
                }
              }
              if (text || buttons.length || heads.length)
                findings.push(`text "${text}", ${buttons.length} buttons, ${heads.length} group heads`);
            }
            return findings;
          });
          if (loading.length)
            console.warn(`${label} ${width}: real content in loading pane: ${loading.join("; ")}; show blank placeholders only`);
        }
        // Compare marked later-load shapes and downstream anchors in either state order, within the same width,
        // theme and phone detail mode. Held, hidden layout still reserves a measurable box.
        if (stateWords.every((word) => ["default", "loading", "detail"].includes(word))) {
          const geometry = await page.evaluate(() => {
            const roles = {
              row: ["Row"],
              column: ["Table.Column"],
              lead: ["Mark", "Avatar", "Loading.Lead"],
              band: ["Band", "Section", "ListGroup", "RecordHead"],
            };
            return {
              later: !!document.querySelector('[data-v2-load="later"]'),
              panes: [...document.querySelectorAll('[data-v2^="Pane"]')].map((pane) => {
                const frame = pane.getBoundingClientRect();
                return Object.fromEntries(
                  Object.entries(roles).map(([role, marks]) => [
                    role,
                    [...pane.querySelectorAll("[data-v2]")].flatMap((element) => {
                      // Hidden held content still reserves space; display:none (including phone panes) does not.
                      if (element.closest('[data-v2^="Pane"]') !== pane || !marks.includes(element.dataset.v2.split(" ")[0])) return [];
                      const rect = element.getBoundingClientRect();
                      if (!rect.width || !rect.height) return [];
                      return [
                        {
                          x: rect.left - frame.left + pane.scrollLeft,
                          y: rect.top - frame.top + pane.scrollTop,
                          width: rect.width,
                          height: rect.height,
                        },
                      ];
                    }),
                  ]),
                );
              }),
            };
          });
          const mode = stateWords.includes("detail") ? "detail" : "list";
          const kind = stateWords.includes("loading") ? "loading" : "default";
          geometryLayouts.set(`${mode}-${kind}`, geometry);
          if (kind === "loading" && !geometry.later)
            console.warn(`${label} ${width}: later-load geometry: mark the loading scene data-v2-load="later"; first paint comes from SSR`);
          const loaded = geometryLayouts.get(`${mode}-default`);
          const pending = geometryLayouts.get(`${mode}-loading`);
          if (loaded && pending?.later) {
            const differences = [];
            const dimensions = { row: ["height"], column: ["x", "width"], lead: ["x", "width", "height"], band: ["y", "height"] };
            if (loaded.panes.length !== pending.panes.length)
              differences.push(`pane count: ${pending.panes.length} loading / ${loaded.panes.length} loaded`);
            loaded.panes.forEach((pane, paneIndex) => {
              const other = pending.panes[paneIndex];
              if (!other) return;
              for (const [role, fields] of Object.entries(dimensions)) {
                if (pane[role].length !== other[role].length)
                  differences.push(`${role} count in pane ${paneIndex + 1}: ${other[role].length} loading / ${pane[role].length} loaded`);
                pane[role].forEach((box, index) => {
                  const before = other[role][index];
                  if (!before) return;
                  for (const field of fields) {
                    const delta = Math.abs(box[field] - before[field]);
                    if (delta > 1)
                      differences.push(`${role} ${index + 1} ${field} in pane ${paneIndex + 1} differs ${delta.toFixed(1)} px`);
                  }
                });
              }
            });
            // Report the first differences without drowning the other advisory checks in a cascading layout shift.
            for (const difference of differences.slice(0, 5)) console.warn(`${label} ${width}: later-load geometry: ${difference}`);
          }
          const anchors = await page.evaluate(() =>
            Object.fromEntries(
              [...document.querySelectorAll("[data-v2-anchor]")].flatMap((element) => {
                const rect = element.getBoundingClientRect();
                const pane = element.closest('[data-v2^="Pane"]');
                return rect.width && rect.height && pane ? [[element.dataset.v2Anchor, rect.top - pane.getBoundingClientRect().top]] : [];
              }),
            ),
          );
          layouts.set(`${mode}-${kind}`, anchors);
          const other = layouts.get(`${mode}-${kind === "loading" ? "default" : "loading"}`);
          if (other)
            for (const [anchor, top] of Object.entries(anchors)) {
              if (other[anchor] === undefined || Math.abs(top - other[anchor]) <= 1) continue;
              console.warn(
                `${label} ${width}: loading layout: anchor "${anchor}" moves ${Math.abs(top - other[anchor]).toFixed(1)} px; reserve late bands`,
              );
            }
        }
        await page.screenshot({ path: `${out}/${label}-${theme}-${width}.png` });
      }
      await page.close();
    }
} finally {
  try {
    await browser?.close();
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}
if (failed) process.exit(1);
