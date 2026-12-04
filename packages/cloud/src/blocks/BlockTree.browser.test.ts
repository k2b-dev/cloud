import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { measureV2Layout } from "../../../ui/src/v2/testing";
import { browserTestConditions, launchBrowser, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import {
  type BlockScene,
  FIT_FIXTURE_COLOUR,
  fixtureImage,
  gustavView,
  imageEdgeScenes,
  imageFitScenes,
  imageLayoutScenes,
  imageStateScenes,
  blockScenes as scenes,
} from "./blocks.fixtures";
import { validateBlocks } from "./validate";

// Islands, flat options and the six-column rows depend on the real layout engine, at desktop and phone widths.
const root = mkdtempSync(resolve(tmpdir(), "cloud-blocks-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { BlockTree } = await import("./BlockTree");
const { LocaleProvider } = await import("@k2b/ui");

/** The server's render, the first frame a person sees: tables still wait for their code. */
const render = (scene: BlockScene) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(BlockTree, {
          blocks: scene.blocks,
          host: "result",
          locale: "de",
          timeZone: "Europe/Berlin",
          choice: scene.choice,
        });
      },
    }),
  );

const ui = resolve(import.meta.dir, "../../../ui");
/** The same scenes drawn in the browser, where a table's code arrives after the first frame. */
const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "BlockTree.browser-harness.tsx")],
    target: "browser",
    format: "esm",
    conditions: browserTestConditions,
    plugins: [
      {
        name: "solid-block-tree-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "BlockTree harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
/** Serves the compiled stylesheet and harness over HTTP: several megabytes through Playwright's route channel cost each page about a second in WebKit (#4082). */
let assets: ReturnType<typeof Bun.serve>;
const ASSETS = ["/styles.css", "/harness.js"];
/** Every other request of a page is answered through the route: the HTML, the icon font and the pictures. */
const fixtureRequest = (url: URL) => !ASSETS.includes(url.pathname);
/** Every address the asset server answered, in order. */
const served: string[] = [];
beforeAll(async () => {
  const [bundle, styles] = await Promise.all([
    buildHarness(),
    Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] }),
  ]);
  if (!styles.success) throw new AggregateError(styles.logs, "Could not compile the global stylesheet.");
  css = await styles.outputs[0]!.text();
  harness = bundle;
  const iconCss = fileURLToPath(import.meta.resolve("@k2b/ui/icons/tabler.css"));
  const source = await Bun.file(iconCss).text();
  const font = source.match(/url\((\.\/[^)"']+\.woff2)[^)]*\)/)?.[1];
  if (!font) throw new Error("The Tabler preset references no WOFF2 file.");
  icons = { css: source.replace(font, "/tabler.woff2"), font: resolve(dirname(iconCss), font) };
  assets = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      served.push(path);
      if (path === "/harness.js") return new Response(harness, { headers: { "content-type": "text/javascript" } });
      if (path === "/styles.css") return new Response(css, { headers: { "content-type": "text/css" } });
      return new Response("Not found", { status: 404 });
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  assets?.stop(true);
});

/** Every picture address the harness asked for, with its query, in order. */
const imageRequests: string[] = [];

const MAIN = `<main style="box-sizing:border-box;padding:24px 16px;max-width:calc(764px + 32px);margin:0 auto">`;

/** The search dialog's preview column (cloud-dev/v2-global-search v9): a v2 scope with its 16 px inset. */
const PREVIEW = (width: number) =>
  `<main class="k2-ui" style="box-sizing:border-box;width:${width}px;padding:14px 16px 20px;background:var(--k2-surface)">`;

const open = async (
  scene: BlockScene,
  width: number,
  drawn: "server" | "browser" = "browser",
  host: "result" | "preview" | "review" = "result",
  clock = false,
  column?: number,
): Promise<Page> => {
  const tab = await browser.newPage({ viewport: { width, height: 1000 } });
  // A fake clock holds frames too, so the caller settles the page once it lets time run again.
  if (clock) await tab.clock.install();
  await tab.route(fixtureRequest, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(".svg")) imageRequests.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/tabler.woff2")
      return route.fulfill({ body: Buffer.from(await Bun.file(icons.font).arrayBuffer()), contentType: "font/woff2" });
    // A picture still being drawn never answers while the test looks; a refused one answers like a missing one.
    if (url.pathname.endsWith("/waiting.svg")) return;
    if (url.pathname.endsWith("/missing.svg"))
      return route.fulfill({ status: 404, contentType: "application/json", body: '{"ok":false,"code":"not_found"}' });
    // A picture refused at first whose later tries are still under way.
    if (url.pathname.endsWith("/later.svg"))
      return url.search
        ? undefined
        : route.fulfill({ status: 404, contentType: "application/json", body: '{"ok":false,"code":"not_found"}' });
    if (url.pathname.endsWith(".svg")) return route.fulfill({ body: fixtureImage(url.pathname), contentType: "image/svg+xml" });
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><style>${icons.css}</style></head>` +
        `<body class="k2b-ui">${column ? PREVIEW(column) : MAIN}${drawn === "server" ? render(scene) : ""}</main>` +
        `${drawn === "browser" ? '<script type="module" src="/harness.js"></script>' : ""}</body></html>`,
    });
  });
  await tab.goto(`${assets.url.origin}/?scene=${scene.name}&host=${host}`);
  if (drawn === "browser") {
    await tab.locator(".cloud-blocks").first().waitFor();
    // Tables and key figures are drawn once their code has arrived and nothing waits any more.
    await tab.waitForFunction(
      () =>
        !document.querySelector(":is(.cloud-blocks__cell[data-kind='Table'], .cloud-blocks__cell[data-kind='Stats']) [aria-busy='true']"),
    );
  }
  if (!clock) await settled(tab);
  return tab;
};

const tableHeights = (tab: Page) =>
  tab.evaluate(() =>
    Array.from(document.querySelectorAll(".cloud-blocks__cell[data-kind='Table'], .cloud-blocks__cell[data-kind='Stats']")).map(
      (cell) => cell.getBoundingClientRect().height,
    ),
  );

/**
 * QA round 27 (#4799): a detail's values stand in the regular weight and in the text colour, a state as its coloured dot
 * and its word, a figure with a problem tone in that tone, and a figure's note under its value. Read in the page.
 */
const qaFacts = () => {
  const style = (element: Element) => getComputedStyle(element);
  const values = [...document.querySelectorAll(".cb-det dd")];
  const plain = values.filter((value) => !value.querySelector('[data-k2-part="Chip"]'));
  const chip = document.querySelector('.cb-det [data-k2-part="Chip"]')!;
  const dot = chip.querySelector("[data-status]")!;
  const cells = [...document.querySelectorAll(".cb-stat")];
  const value = (cell: Element) => cell.querySelector(".v")!;
  const note = cells[1]!.querySelector(".o")!;
  const probe = document.createElement("span");
  probe.style.color = "var(--k2-warn-ink)";
  document.querySelector(".cb-stats")!.append(probe);
  const warnInk = style(probe).color;
  probe.remove();
  return {
    weights: [...new Set(plain.map((element) => style(element).fontWeight))],
    plainColour: [...new Set(plain.map((element) => style(element).color))].length,
    textColour: style(plain[0]!).color,
    state: {
      word: chip.textContent?.trim(),
      dot: dot.getBoundingClientRect().width > 0 && style(dot).backgroundColor !== "rgba(0, 0, 0, 0)",
      colour: style(chip).color,
    },
    open: style(value(cells[2]!)).color === warnInk,
    brutto: style(value(cells[0]!)).color === warnInk,
    note: { text: note.textContent, under: note.getBoundingClientRect().top >= value(cells[1]!).getBoundingClientRect().bottom },
  };
};
type QaFacts = ReturnType<typeof qaFacts>;
const expectQaFacts = (look: QaFacts) => {
  expect(look.weights).toEqual(["400"]);
  expect(look.plainColour).toBe(1);
  expect(look.state.word).toBe("Überfällig");
  expect(look.state.dot).toBe(true);
  expect(look.state.colour).not.toBe(look.textColour);
  expect(look.open).toBe(true);
  expect(look.brutto).toBe(false);
  expect(look.note).toEqual({ text: "Anzahlung 15.10.", under: true });
};

describe("BlockTree", () => {
  // The same record in a conversation (v24 panels): the same four facts.
  test("the record in a conversation keeps regular values, a state as dot and word, the problem tone and the note", async () => {
    const tab = await open(scenes.find((entry) => entry.name === "09-datensatz-grids")!, 1440);
    try {
      expectQaFacts(await tab.evaluate(qaFacts));
    } finally {
      await tab.close();
    }
  });

  // The search preview of the approved mockup: figures in one framed strip, fields in a framed panel with their label
  // column, all on v2's type roles, whole and uncut, beside the dialog's list (724 px at 1440) and on the phone (390 px).
  for (const [width, column] of [
    [1440, 724],
    [390, 390],
  ] as const)
    test(`the record preview at ${column} px keeps v2's layout rules and the mockup's panels`, async () => {
      const scene = scenes.find((entry) => entry.name === "09-datensatz-grids")!;
      const tab = await open(scene, width, "browser", "preview", false, column);
      try {
        const layout = await measureV2Layout(tab, { root: "main" });
        expect(layout.problems).toEqual([]);
        // a mail's fields and its text keep the same rules
        const message = await open(scenes.find((entry) => entry.name === "10-nachricht-mail")!, width, "browser", "preview", false, column);
        try {
          expect((await measureV2Layout(message, { root: "main" })).problems).toEqual([]);
          const shots = process.env.CAPBLOCKS_SHOTS;
          if (shots) await message.locator("main").screenshot({ path: resolve(shots, `10-preview-light-${column}.png`) });
        } finally {
          await message.close();
        }
        const look = await tab.evaluate(() => {
          const stats = document.querySelector(".cb-stats")!;
          const cells = [...stats.querySelectorAll(".cb-stat")];
          const panel = document.querySelector(".cb-pn")!;
          const rows = [...panel.querySelectorAll(".cb-det > div")];
          const style = (element: Element) => getComputedStyle(element);
          return {
            frames: [stats, panel].map((element) => `${style(element).borderTopWidth} ${style(element).borderTopLeftRadius}`),
            dividers: cells.map((cell) => style(cell).borderLeftWidth),
            value: `${style(stats.querySelector(".v")!).fontSize}/${style(stats.querySelector(".v")!).lineHeight} ${style(stats.querySelector(".v")!).fontWeight}`,
            open: style(cells[2]!.querySelector(".v")!).color === style(cells[0]!.querySelector(".v")!).color ? "same" : "state",
            labels: rows.map((row) => Math.round(row.querySelector("dd")!.getBoundingClientRect().left - row.getBoundingClientRect().left)),
            lines: rows.map((row) => style(row).borderTopWidth),
          };
        });
        expect(look.frames).toEqual(["1px 14px", "1px 14px"]);
        expect(look.dividers).toEqual(["0px", "1px", "1px"]);
        expect(look.value).toBe("18px/24px 600");
        expect(look.open).toBe("state");
        // one label column: 14 px inset, 132 px and the gap beside the list, 104 px on the phone
        expect(new Set(look.labels)).toEqual(new Set([column === 724 ? 158 : 130]));
        expect(look.lines).toEqual(["0px", ...Array.from({ length: 6 }, () => "1px")]);
        expectQaFacts(await tab.evaluate(qaFacts));
        const shots = process.env.CAPBLOCKS_SHOTS;
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await tab.locator("main").screenshot({ path: resolve(shots, `09-preview-light-${column}.png`) });
        }
      } finally {
        await tab.close();
      }
    });

  for (const width of [1440, 390])
    test(`at ${width} px a long place name wraps and stays whole, and a past appointment stays readable in light and dark`, async () => {
      const tab = await open(scenes.find((entry) => entry.name === "11-tag-und-zustand")!, width);
      try {
        const places = await tab.evaluate(() => {
          const line = document.querySelector<HTMLElement>(".cb-short")!;
          const label = line.querySelector("a")!;
          const read = (text: string) => {
            label.lastChild!.textContent = text;
            const box = line.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(label);
            const words = range.getBoundingClientRect();
            return { inside: words.right <= box.right + 1 && words.bottom <= box.bottom + 1, cut: line.scrollWidth > line.clientWidth + 1 };
          };
          return [read("Wochenplan für die Werkstatt und das Lager ".repeat(4)), read("W".repeat(200))];
        });
        for (const place of places) expect(place).toEqual({ inside: true, cut: false });
        for (const theme of ["light", "dark"] as const) {
          const ratios = await tab.evaluate((name) => {
            document.documentElement.dataset.theme = name;
            document.documentElement.classList.toggle("dark", name === "dark");
            const row = document.querySelector<HTMLElement>('.cb-ev[data-state="past"]')!;
            const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
            const rgb = (color: string) => {
              canvas.clearRect(0, 0, 1, 1);
              canvas.fillStyle = color;
              canvas.fillRect(0, 0, 1, 1);
              return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
            };
            const luminance = (color: string) =>
              rgb(color)
                .map((value) => value / 255)
                .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
                .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
            const surface = document.createElement("span");
            surface.style.background = "var(--k2-surface)";
            row.append(surface);
            const ground = luminance(getComputedStyle(surface).backgroundColor);
            surface.remove();
            return [".nm", ".t"].map((part) => {
              const ink = luminance(getComputedStyle(row.querySelector(part)!).color);
              return (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
            });
          }, theme);
          for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
        }
      } finally {
        await tab.close();
      }
    });

  test("every fixture is a valid bound result view of its app", () => {
    for (const scene of scenes)
      expect(() => validateBlocks(scene.blocks, "result", { appId: scene.app.slice(1), appPrefixes: [scene.app] })).not.toThrow();
  });

  // Guards #4082: the compiled assets passed through the route channel, so a test opening three pages ran out of time in WebKit.
  test("each page receives the compiled stylesheet and harness over HTTP, outside Playwright's route channel", async () => {
    served.length = 0;
    const tab = await open(scenes[0]!, 1440);
    try {
      expect(served.toSorted()).toEqual(ASSETS.toSorted());
    } finally {
      await tab.close();
    }
  });

  for (const width of [1440, 390])
    for (const scene of scenes)
      test(`${scene.name} at ${width} px: no hull, islands only for media cards and frames, nothing overflows`, async () => {
        const tab = await open(scene, width);
        try {
          const facts = await tab.evaluate(() => {
            const shadow = (node: Element | null) => (node ? getComputedStyle(node).boxShadow : "none");
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              hull: getComputedStyle(document.querySelector(".cloud-blocks")!).backgroundColor,
              mediaCards: document.querySelectorAll(".cloud-blocks__card[data-island]").length,
              textCards: document.querySelectorAll(".cloud-blocks__card:not([data-island])").length,
              optionShadows: Array.from(document.querySelectorAll(".cloud-blocks__choice [role='radio'], .cloud-blocks__choice label")).map(
                shadow,
              ),
              cells: Array.from(document.querySelectorAll(".cloud-blocks__cell")).map((cell) =>
                Math.round(cell.getBoundingClientRect().width),
              ),
              selected: Array.from(document.querySelectorAll(".cloud-blocks__card[data-selected] .cloud-blocks__card-title")).map(
                (node) => node.textContent,
              ),
              brokenImages: Array.from(document.images).filter((image) => image.complete && image.naturalWidth === 0).length,
            };
          });
          expect(facts.overflow).toBe(0);
          expect(facts.hull).toBe("rgba(0, 0, 0, 0)");
          expect(facts.textCards).toBe(0);
          expect(facts.brokenImages).toBe(0);
          // Options of a choice are controls: flat, never raised.
          // A control's edge may be drawn as an inset ring; a blurred drop shadow would lift it.
          // Main #3681 reserves a transparent 3 px focus ring. Its spread is not blur or a raised island.
          for (const value of facts.optionShadows)
            expect(
              value
                .split(/,(?![^(]*\))/)
                .filter((layer) => layer.trim() !== "rgba(0, 0, 0, 0) 0px 0px 0px 3px")
                .filter((layer) => !layer.includes("inset") && /-?\d+px -?\d+px [1-9]/.test(layer)),
            ).toEqual([]);
          if (scene.name === "03-reise-gewaehlt") expect(facts.selected).toEqual(["Trattoria Lucia"]);
          if (scene.name === "07-tabelle-grids") {
            // A row with a target leads there: one Open link per row, in the app, in the same tab.
            const links = await tab
              .getByRole("link", { name: "Öffnen" })
              .evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("href"), node.getAttribute("target")]));
            expect(links).toEqual([
              ["/grids/lager-nord/r/12", null],
              ["/grids/lager-nord/r/31", null],
              ["/grids/lager-nord/r/7", null],
            ]);
          }
          if (scene.name === "04-finanzen-uebersicht") {
            // Key figures span the row; chart and table share it on a wide column and stack on a phone.
            const [, chart, table] = facts.cells;
            if (width === 1440) expect(Math.abs(chart! - table!)).toBeLessThanOrEqual(1);
            else expect(chart).toBe(facts.cells[0]);
          }
          const shots = process.env.CAPBLOCKS_SHOTS;
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await tab.screenshot({ path: resolve(shots, `${scene.name}-light-${width}.png`), fullPage: true });
          }
        } finally {
          await tab.close();
        }
      });

  test("Gustav's analysis is a view he may show: the same check his show tool and cloud.view run", async () => {
    const { checkGustavView } = await import("../ai/gustav-views");
    expect(checkGustavView({ version: 1, blocks: gustavView })).toEqual({ view: { version: 1, blocks: gustavView } });
  });

  for (const width of [1440, 390])
    test(`at ${width} px Gustav's chart and table in the chat stand side by side on a wide column and stack on a phone`, async () => {
      const scene = scenes.find((entry) => entry.name === "08-gustav-auswertung")!;
      const tab = await open(scene, width);
      try {
        await tab.locator(".cloud-blocks__cell[data-kind='Chart'] .k2b-chart__svg svg").waitFor();
        const facts = await tab.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const chart = box(".cloud-blocks__cell[data-kind='Chart']");
          const table = box(".cloud-blocks__cell[data-kind='Table']");
          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            chart: { top: Math.round(chart.top), left: Math.round(chart.left), width: Math.round(chart.width) },
            table: {
              top: Math.round(table.top),
              left: Math.round(table.left),
              width: Math.round(table.width),
              bottom: Math.round(chart.bottom),
            },
            column: Math.round(box(".cloud-blocks").width),
            points: document.querySelectorAll(".cloud-blocks__cell[data-kind='Chart'] svg [data-chart-role]").length,
            // The rows a reader sees; a hidden copy keeps the table's room while its code loads.
            rows: Array.from(document.querySelectorAll(".cloud-blocks__cell[data-kind='Table'] .k2b-data-table__row"))
              .filter((row) => !row.closest("[aria-hidden='true']"))
              .map((row) => row.textContent?.trim()),
          };
        });
        expect(facts.overflow).toBe(0);
        expect(facts.points).toBeGreaterThan(0);
        expect(facts.rows).toHaveLength(4);
        expect(facts.rows[0]).toContain("Galerie Albers");
        if (width === 1440) {
          // One row: the chart left, the table right, equally wide.
          expect(facts.chart.top).toBe(facts.table.top);
          expect(facts.table.left).toBeGreaterThan(facts.chart.left);
          expect(Math.abs(facts.chart.width - facts.table.width)).toBeLessThanOrEqual(1);
        } else {
          // A phone stacks them, each the column's width.
          expect(facts.table.top).toBeGreaterThanOrEqual(facts.table.bottom);
          expect(facts.chart.width).toBe(facts.table.width);
        }
        const shots = process.env.CAPBLOCKS_SHOTS;
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await tab.screenshot({ path: resolve(shots, `${scene.name}-chat-light-${width}.png`), fullPage: true });
        }
      } finally {
        await tab.close();
      }
    });

  for (const width of [1440, 390])
    test(`at ${width} px a search preview's picture keeps one 4:3 place while it loads, once drawn, and when refused`, async () => {
      const shots = process.env.CAPBLOCKS_SHOTS;
      const states = [];
      let waitBox: { x: number; y: number; width: number; height: number } | null = null;
      let asked: string[] = [];
      for (const scene of imageStateScenes) {
        const refusedScene = scene.name === "15-suche-datei-fehlt";
        imageRequests.length = 0;
        const tab = await open(scene, width, "browser", "preview", refusedScene);
        try {
          if (scene.name === "15-suche-datei")
            await tab.waitForFunction(() => Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0));
          if (refusedScene) {
            // An <img> cannot tell a picture still being drawn (202) from a missing one: it waits on the muted place and
            // asks twice more, 2 s apart, before the stand-in shows.
            for (const attempt of [1, 2]) {
              await tab.locator(".cloud-blocks__image-wait").waitFor();
              if (attempt === 1) waitBox = await tab.locator(".cloud-blocks__image-wait").boundingBox();
              await tab.clock.runFor(2_000);
            }
            await tab.locator(".cloud-blocks__image-missing").waitFor();
            await tab.clock.resume();
            asked = [...imageRequests];
          }
          await settled(tab);
          states.push(
            await tab.evaluate(() => {
              const box = (selector: string) => {
                const rect = document.querySelector(selector)!.getBoundingClientRect();
                return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
              };
              const missing = document.querySelector(".cloud-blocks__image-missing");
              return {
                picture: box(".cloud-blocks__image"),
                details: box(".cloud-blocks__cell[data-kind='Detail']"),
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                images: document.images.length,
                stand_in: missing ? { role: missing.getAttribute("role"), label: missing.getAttribute("aria-label") } : null,
                stand_in_box: missing ? box(".cloud-blocks__image-missing") : null,
              };
            }),
          );
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await tab.screenshot({ path: resolve(shots, `${scene.name}-light-${width}.png`), fullPage: true });
          }
        } finally {
          await tab.close();
        }
      }
      const [drawn, loading, refused] = states;
      expect(drawn!.overflow).toBe(0);
      expect(drawn!.stand_in).toBeNull();
      expect(drawn!.picture.width).toBeGreaterThan(0);
      expect(Math.abs(drawn!.picture.width / drawn!.picture.height - 4 / 3)).toBeLessThan(0.01);
      // Loading shows the muted place itself; a refused picture leaves a labelled stand-in of the same size.
      expect(loading!.images).toBe(1);
      expect(refused!.images).toBe(0);
      expect(refused!.stand_in).toEqual({ role: "img", label: "Vase_Albers_Boden.jpg" });
      expect(refused!.stand_in_box).toEqual(refused!.picture);
      // The first frame asked once; each later try asked under a fresh address, then nothing more.
      expect(asked).toEqual(["/kunst/images/missing.svg", "/kunst/images/missing.svg?retry=1", "/kunst/images/missing.svg?retry=2"]);
      expect(waitBox && { top: waitBox.y, left: waitBox.x, width: waitBox.width, height: waitBox.height }).toEqual(drawn!.picture);
      for (const state of [loading!, refused!]) {
        expect(state.overflow).toBe(0);
        expect(state.picture).toEqual(drawn!.picture);
        expect(state.details).toEqual(drawn!.details);
      }
    });

  for (const width of [1440, 390])
    test(`at ${width} px a picture is at most 24 rem wide in a result, and a 4:3 thumbnail beside its details in an approval`, async () => {
      for (const scene of imageLayoutScenes) {
        expect(() => validateBlocks(scene.blocks, scene.host, { appId: scene.app.slice(1), appPrefixes: [scene.app] })).not.toThrow();
        const tab = await open(scene, width, "browser", scene.host);
        try {
          await tab.waitForFunction(() => Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0));
          await settled(tab);
          const facts = await tab.evaluate(() => {
            const box = (node: Element) => {
              const rect = node.getBoundingClientRect();
              return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
            };
            const figure = document.querySelector(".cloud-blocks__image")!;
            const cell = figure.closest(".cloud-blocks__cell")!;
            const detail = document.querySelector(".cloud-blocks__cell[data-media-row] > :not(.cloud-blocks__image)");
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              cell: box(cell),
              mediaRow: cell.hasAttribute("data-media-row"),
              figure: box(figure),
              picture: box(figure.querySelector("img")!),
              detail: detail ? box(detail) : null,
              rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
            };
          });
          expect(facts.overflow).toBe(0);
          if (scene.host === "result") {
            // Its own place, at most 24 rem wide on a wide column and the whole column on a phone, in its own ratio.
            expect(facts.mediaRow).toBe(false);
            expect(facts.figure.width).toBe(Math.min(24 * facts.rem, facts.cell.width));
            expect(facts.picture).toEqual(facts.figure);
            expect(Math.abs(facts.figure.width / facts.figure.height - 16 / 9)).toBeLessThan(0.01);
          } else {
            // The thumbnail of what changes: 6 rem, 4:3, its details to its right.
            expect(facts.mediaRow).toBe(true);
            expect(facts.figure.width).toBe(6 * facts.rem);
            expect(facts.picture.width).toBe(facts.figure.width);
            expect(Math.abs(facts.picture.width / facts.picture.height - 4 / 3)).toBeLessThan(0.01);
            expect(facts.detail!.left).toBeGreaterThan(facts.figure.left + facts.figure.width);
          }
          const shots = process.env.CAPBLOCKS_SHOTS;
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await tab.screenshot({ path: resolve(shots, `${scene.name}-light-${width}.png`), fullPage: true });
          }
        } finally {
          await tab.close();
        }
      }
    });

  for (const width of [1440, 390])
    for (const host of ["preview", "review"] as const)
      test(`at ${width} px a portrait or landscape picture is fitted whole into the same place in a ${host === "preview" ? "search preview" : "approval"}`, async () => {
        /** The picture's place, its details, and where the picture's own colour runs along its middle row and column. */
        const measure = async (tab: Page) => {
          const place = tab.locator(".cloud-blocks__image img");
          const shot = (await place.screenshot()).toString("base64");
          return tab.evaluate(
            async ({ shot, colour }) => {
              const box = (node: Element) => {
                const rect = node.getBoundingClientRect();
                return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
              };
              const image = new Image();
              image.src = `data:image/png;base64,${shot}`;
              await image.decode();
              const canvas = document.createElement("canvas");
              canvas.width = image.naturalWidth;
              canvas.height = image.naturalHeight;
              const context = canvas.getContext("2d")!;
              context.drawImage(image, 0, 0);
              const picture = (x: number, y: number) => {
                const [r, g, b] = context.getImageData(x, y, 1, 1).data;
                return Math.abs(r! - colour[0]) + Math.abs(g! - colour[1]) + Math.abs(b! - colour[2]) < 24;
              };
              const run = (length: number, at: (index: number) => boolean) => {
                const hits = Array.from({ length }, (_, index) => index).filter(at);
                return hits.length ? { from: hits[0]!, to: hits.at(-1)! + 1 } : null;
              };
              const [width, height] = [canvas.width, canvas.height];
              const img = document.querySelector(".cloud-blocks__image img")!;
              return {
                place: box(img),
                // In an approval the details share the picture's row; in a search preview they have a cell of their own.
                details: box(
                  document.querySelector(
                    ":is(.cloud-blocks__cell[data-kind='Detail'], .cloud-blocks__cell[data-media-row] > :not(.cloud-blocks__image))",
                  )!,
                ),
                fit: getComputedStyle(img).objectFit,
                ground: getComputedStyle(img).backgroundColor,
                shot: { width, height },
                row: run(width, (x) => picture(x, Math.floor(height / 2))),
                column: run(height, (y) => picture(Math.floor(width / 2), y)),
              };
            },
            { shot, colour: FIT_FIXTURE_COLOUR },
          );
        };
        {
          const facts: Partial<Record<(typeof imageFitScenes)[number]["shape"], Awaited<ReturnType<typeof measure>>>> = {};
          for (const scene of imageFitScenes.filter((entry) => entry.host === host)) {
            expect(() => validateBlocks(scene.blocks, host, { appId: scene.app.slice(1), appPrefixes: [scene.app] })).not.toThrow();
            const tab = await open(scene, width, "browser", host);
            try {
              await tab.waitForFunction(() => Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0));
              await settled(tab);
              facts[scene.shape] = await measure(tab);
              const shots = process.env.CAPBLOCKS_SHOTS;
              if (shots) {
                mkdirSync(shots, { recursive: true });
                await tab.screenshot({ path: resolve(shots, `${scene.name}-light-${width}.png`), fullPage: true });
              }
            } finally {
              await tab.close();
            }
          }
          const { m_12: square, hoch, quer } = facts as Required<typeof facts>;
          // One 4:3 place for every shape: the picture never makes it taller, and the details beside or below never move.
          expect(Math.abs(square.place.width / square.place.height - 4 / 3)).toBeLessThan(0.01);
          for (const shape of [hoch, quer]) {
            expect(shape.place).toEqual(square.place);
            expect(shape.details).toEqual(square.details);
            expect(shape.fit).toBe("contain");
            expect(shape.ground).toBe(square.ground);
          }
          const { width: w, height: h } = hoch.shot;
          // An edge pixel may be blended with the ground (WebKit), so the picture's own edges count to within 1 px.
          // Portrait: the whole height, centred, with the muted ground on both sides.
          expect(hoch.column!.from).toBeLessThanOrEqual(1);
          expect(hoch.column!.to).toBeGreaterThanOrEqual(h - 1);
          expect(Math.abs(hoch.row!.to - hoch.row!.from - (h * 90) / 160)).toBeLessThanOrEqual(2);
          expect(Math.abs(hoch.row!.from - (w - hoch.row!.to))).toBeLessThanOrEqual(2);
          expect(hoch.row!.from).toBeGreaterThan(w / 8);
          // Landscape: the whole width, centred, with the muted ground above and below.
          expect(quer.row!.from).toBeLessThanOrEqual(1);
          expect(quer.row!.to).toBeGreaterThanOrEqual(w - 1);
          expect(Math.abs(quer.column!.to - quer.column!.from - (w * 90) / 160)).toBeLessThanOrEqual(2);
          expect(Math.abs(quer.column!.from - (h - quer.column!.to))).toBeLessThanOrEqual(2);
          expect(quer.column!.from).toBeGreaterThan(h / 16);
        }
      });

  for (const width of [1440, 390])
    test(`at ${width} px a caption below a picture with a ratio never makes the picture smaller`, async () => {
      const scene = imageEdgeScenes.find((entry) => entry.name === "19-bild-unterschrift")!;
      expect(() => validateBlocks(scene.blocks, "result", { appId: "kunst", appPrefixes: [scene.app] })).not.toThrow();
      const tab = await open(scene, width);
      try {
        await tab.waitForFunction(() => Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0));
        await settled(tab);
        const facts = await tab.evaluate(() => {
          const box = (selector: string) => {
            const rect = document.querySelector(selector)!.getBoundingClientRect();
            return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
          };
          return {
            figure: box(".cloud-blocks__image"),
            picture: box(".cloud-blocks__image img"),
            caption: box(".cloud-blocks__image figcaption"),
            cell: box(".cloud-blocks__cell"),
            rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
          };
        });
        // The picture keeps the full width and its own 16:9; the caption adds its line below instead.
        expect(facts.picture.width).toBe(Math.min(24 * facts.rem, facts.cell.width));
        expect(facts.picture.width).toBe(facts.figure.width);
        expect(Math.abs(facts.picture.width / facts.picture.height - 16 / 9)).toBeLessThan(0.01);
        expect(facts.caption.top).toBeGreaterThanOrEqual(facts.picture.top + facts.picture.height);
        expect(facts.figure.height).toBeGreaterThan(facts.picture.height);
      } finally {
        await tab.close();
      }
    });

  test("a picture without a ratio keeps one small place while it waits for a later try and while that try loads", async () => {
    const scene = imageEdgeScenes.find((entry) => entry.name === "20-bild-ohne-format-wartet")!;
    imageRequests.length = 0;
    const tab = await open(scene, 1440, "browser", "result", true);
    try {
      const height = (selector: string) => tab.locator(selector).evaluate((node) => node.getBoundingClientRect().height);
      const rem = await tab.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
      const heights: number[] = [];
      for (const attempt of [1, 2]) {
        await tab.locator(".cloud-blocks__image-wait").waitFor();
        heights.push(await height(".cloud-blocks__image-wait"));
        const asked = tab.waitForRequest((request) => request.url().endsWith(`later.svg?retry=${attempt}`));
        await tab.clock.runFor(2_000);
        // The later try is under way, asked and not answered: its picture holds the same place as the wait before it.
        await tab.locator(`.cloud-blocks__image img[data-retry][src$="retry=${attempt}"]`).waitFor();
        await asked;
        heights.push(await height(".cloud-blocks__image img"));
        if (attempt === 1) await tab.evaluate(() => document.querySelector(".cloud-blocks__image img")!.dispatchEvent(new Event("error")));
      }
      await tab.clock.resume();
      expect(heights).toEqual([3 * rem, 3 * rem, 3 * rem, 3 * rem]);
      expect(imageRequests).toEqual(["/kunst/images/later.svg", "/kunst/images/later.svg?retry=1", "/kunst/images/later.svg?retry=2"]);
    } finally {
      await tab.close();
    }
  });

  test("a flat picture with a ratio keeps the height of its ratio while it waits, even below the small place", async () => {
    const scene = imageEdgeScenes.find((entry) => entry.name === "21-bild-flach-wartet")!;
    expect(() => validateBlocks(scene.blocks, "result", { appId: "kunst", appPrefixes: [scene.app] })).not.toThrow();
    imageRequests.length = 0;
    const tab = await open(scene, 1440, "browser", "result", true);
    try {
      const place = () => tab.locator(".cloud-blocks__image-place").evaluate((node) => node.getBoundingClientRect().height);
      const text = () => tab.locator(".cloud-blocks__cell[data-kind='Text']").evaluate((node) => node.getBoundingClientRect().top);
      const first = { place: await place(), text: await text() };
      await tab.locator(".cloud-blocks__image-wait").waitFor();
      const waiting = { place: await place(), text: await text() };
      await tab.clock.runFor(2_000);
      await tab.locator('.cloud-blocks__image img[data-retry][src$="retry=1"]').waitFor();
      const retrying = { place: await place(), text: await text() };
      await tab.clock.resume();
      const width = await tab.locator(".cloud-blocks__image-place").evaluate((node) => node.getBoundingClientRect().width);
      // The ratio alone sets the height: no state grows the place, so the text below never moves.
      expect(Math.abs(first.place - width / 12)).toBeLessThan(1);
      expect(waiting).toEqual(first);
      expect(retrying).toEqual(first);
    } finally {
      await tab.close();
    }
  });

  test("before hydration only a requested picture that does not decode counts as failed", async () => {
    const tab = await open(imageEdgeScenes[0]!, 1440);
    try {
      const failed = await tab.evaluate(async () => {
        const picture = (src: string, style = "") => {
          const image = document.createElement("img");
          image.loading = "lazy";
          image.src = src;
          image.setAttribute("style", `display:block;width:96px;height:72px;${style}`);
          document.body.append(image);
          return image;
        };
        const refused = picture("/kunst/images/missing.svg");
        const viewBoxOnly = picture("/kunst/images/hoch.svg");
        // Far below the viewport: a lazy picture there has not been asked for yet.
        const below = picture("/kunst/images/missing.svg?below", "margin-top:40000px");
        await Promise.all(
          [refused, viewBoxOnly].map(
            (image) =>
              new Promise<void>((done) => {
                if (image.complete) return done();
                image.addEventListener("load", () => done(), { once: true });
                image.addEventListener("error", () => done(), { once: true });
              }),
          ),
        );
        return Promise.all([refused, viewBoxOnly, below].map((image) => window.failedBeforeHydration(image)));
      });
      expect(failed).toEqual([true, false, false]);
    } finally {
      await tab.close();
    }
  });

  for (const width of [1440, 390])
    test(`at ${width} px tables keep the room of their first frame when their code arrives`, async () => {
      // key figures stand whole from the first frame (no code to load); tables keep the room their frame reserves
      for (const scene of scenes.filter((entry) => entry.blocks.some((block) => block.kind === "Table"))) {
        const first = await open(scene, width, "server");
        const drawn = await open(scene, width);
        try {
          const waiting = await first.evaluate(
            () =>
              document.querySelectorAll(
                ":is(.cloud-blocks__cell[data-kind='Table'], .cloud-blocks__cell[data-kind='Stats']) [aria-busy='true']",
              ).length,
          );
          expect(waiting).toBeGreaterThan(0);
          const before = await tableHeights(first);
          const after = await tableHeights(drawn);
          expect(after.length).toBe(before.length);
          for (const [index, height] of after.entries()) expect(Math.abs(height - before[index]!)).toBeLessThanOrEqual(0.5);
        } finally {
          await first.close();
          await drawn.close();
        }
      }
    });
});
