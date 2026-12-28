import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { IllustrationName } from "../internal/illustration";

// The spot illustrations as the server sends them, measured in Chromium: each stays 160 × 120 in a place that would
// stretch or squeeze it, its drawing stays inside the grid, every role has a colour in light and in dark that follows
// the app's colour, the one strong element stands 3:1 apart from the surface, and assistive technology hears only the
// words of the state, never the picture.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-illustration-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Empty, Illustration } = await import("./index");

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const names: IllustrationName[] = [
  "welcome",
  "folder",
  "done",
  "inbox",
  "calendar",
  "search",
  "filter",
  "preview",
  "upload",
  "missing",
  "error",
  "lock",
  "offline",
];
const art = (name: IllustrationName) => renderToString(() => createComponent(Illustration, { name }));
const empty = renderToString(() =>
  createComponent(Empty, {
    illustration: createComponent(Illustration, { name: "folder" }),
    title: "Dieser Ordner ist leer",
    text: "Zieh Dateien hierher oder lade sie hoch.",
    action: { label: "Hochladen", icon: "upload", href: "#hochladen" },
  }),
);
// the same state whose main action the floating button repeats, and one beside it whose way out is its own
const floating = renderToString(() =>
  createComponent(Empty, {
    illustration: createComponent(Illustration, { name: "folder" }),
    title: "Dieser Ordner ist leer",
    text: "Zieh Dateien hierher oder lade sie hoch.",
    action: { label: "Hochladen", icon: "upload", href: "#hochladen", floats: true },
    secondary: { label: "Ordner anlegen", href: "#neu" },
  }),
);

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (body: string, run: (page: Page) => Promise<void>, width = 1440, sheet = css) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${sheet}</style><style>html, body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head><body>${body}</body></html>`,
    );
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("each motif stays 160 × 120 where a flex column, a grid cell or a narrow place would stretch or squeeze it", async () => {
  const places = [
    'style="display: flex; flex-direction: column; align-items: stretch; width: 800px"',
    'style="display: grid; grid-template-columns: 600px; height: 400px"',
    'style="display: flex; width: 100px; overflow: hidden"',
  ];
  await withPage(places.map((place) => `<div class="k2-ui" ${place}>${names.map(art).join("")}</div>`).join(""), async (page) => {
    const boxes = await page.locator("svg.k2-ill").evaluateAll((svgs) =>
      svgs.map((svg) => {
        const box = svg.getBoundingClientRect();
        return `${svg.getAttribute("data-name")} ${box.width}×${box.height}`;
      }),
    );
    expect(boxes).toHaveLength(names.length * places.length);
    for (const box of boxes) expect(box).toMatch(/ 160×120$/);
  });
});

test("each drawing stays inside its grid, with room for its widest stroke", async () => {
  await withPage(`<div class="k2-ui">${names.map(art).join("")}</div>`, async (page) => {
    const outside = await page.locator("svg.k2-ill > g").evaluateAll((groups) =>
      groups.flatMap((group) => {
        const box = (group as SVGGraphicsElement).getBBox();
        const name = group.parentElement!.getAttribute("data-name");
        // the accent's stroke is 4 wide: half of it reaches past the geometry
        return box.x >= 2 && box.y >= 2 && box.x + box.width <= 158 && box.y + box.height <= 118
          ? []
          : [`${name}: ${box.x},${box.y} ${box.width}×${box.height}`];
      }),
    );
    expect(outside).toEqual([]);
  });
});

type Paint = Record<string, string>;
const paints = (page: Page, scope: string) =>
  page.locator(`${scope} svg.k2-ill[data-name="folder"]`).evaluate((svg): Paint => {
    const roles: Paint = {};
    for (const shape of svg.querySelectorAll<SVGElement>("[class^='k2-ill-']")) {
      const style = getComputedStyle(shape);
      roles[shape.getAttribute("class")!] = `${style.fill} | ${style.stroke}`;
    }
    roles.surface = getComputedStyle(svg.closest(".k2-ui")!).getPropertyValue("--k2-surface").trim();
    return roles;
  });

test("every role has a colour in light and dark, and follows the app's colour", async () => {
  const motif = names.map(art).join("");
  await withPage(
    `<div class="k2-ui" id="light">${motif}</div>
     <div class="k2-ui" data-theme="dark" id="dark">${motif}</div>
     <div class="dark"><div class="k2-ui" data-theme="light" id="island">${motif}</div></div>
     <div style="--k2-app: #0f766e"><div class="k2-ui" id="teal">${motif}</div><div class="k2-ui dark" id="teal-dark">${motif}</div></div>`,
    async (page) => {
      const light = await paints(page, "#light");
      const dark = await paints(page, "#dark");
      const teal = await paints(page, "#teal");
      const tealDark = await paints(page, "#teal-dark");
      // a light island inside a dark page draws as light
      expect(await paints(page, "#island")).toEqual(light);
      for (const role of ["k2-ill-back", "k2-ill-paper", "k2-ill-text", "k2-ill-front", "k2-ill-accent"]) {
        expect(light[role]).toBeDefined();
        expect(light[role]).not.toBe("none | none");
        expect(dark[role]).not.toBe(light[role]);
        if (role !== "k2-ill-paper") expect(teal[role]).not.toBe(light[role]);
        expect(tealDark[role]).not.toBe(teal[role]);
      }
    },
  );
});

// App colours an app may set alone, without the platform's readable ink: the blue of v2 (none set), dark and mid tones,
// and the hard ones, yellow, ochre, pale greys and a pale yellow, whose own ink as text falls under 3:1 in light.
const appColours = ["", "#0f766e", "#1e1b4b", "#eab308", "#a16207", "#d4d4d8", "#cbd5e1", "#fef08a", "#ffffff"];

// A browser without relative colours skips every `@supports (color: oklch(from …))` block: the same sheet without them
// (the clamp of the pictures in a choice and the one of the illustrations).
const relativeBlocks: string[] = [];
const withoutRelative = (() => {
  let sheet = css;
  for (let start = sheet.indexOf("@supports (color: oklch(from "); start >= 0; start = sheet.indexOf("@supports (color: oklch(from ")) {
    let depth = 0;
    let end = start;
    for (; end < sheet.length; end++) {
      if (sheet[end] === "{") depth++;
      if (sheet[end] === "}" && --depth === 0) break;
    }
    relativeBlocks.push(sheet.slice(start, end + 1));
    sheet = sheet.slice(0, start) + sheet.slice(end + 1);
  }
  return sheet;
})();
const sheets = [
  ["with relative colours", css],
  ["without relative colours", withoutRelative],
] as const;

test("the sheet for a browser without relative colours lacks exactly the clamps", () => {
  expect(css).toContain("oklch(from");
  expect(withoutRelative).not.toContain("oklch(from");
  // two small blocks: the clamp of the pictures in a choice and the one of the illustrations, nothing else
  expect(relativeBlocks.map((block) => ["--k2-pic-", "--k2-ill-"].filter((name) => block.includes(name)))).toEqual([
    ["--k2-pic-"],
    ["--k2-ill-"],
  ]);
  for (const block of relativeBlocks) expect(block.length).toBeLessThan(2000);
});

for (const [path, sheet] of sheets)
  test(`the one strong element stands 3:1 apart from every place it stands on, with any app colour, in light and dark, ${path}`, async () => {
    const folder = art("folder");
    await withPage(
      appColours
        .map(
          (colour) =>
            `<div style="${colour ? `--k2-app: ${colour}` : ""}"><div class="k2-ui" data-app="${colour || "none"}">${folder}</div><div class="k2-ui" data-theme="dark" data-app="${colour || "none"}">${folder}</div></div>`,
        )
        .join(""),
      async (page) => {
        const below = await page.evaluate(() => {
          const channel = (value: number) => {
            const c = value / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          };
          // a mixed or relative colour computes as `color(srgb …)` or `oklch(…)`: one pixel of a canvas gives its 0–255
          // channels in any notation, mapped into sRGB as the page paints it
          const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
          const luminance = (colour: string) => {
            pixel.clearRect(0, 0, 1, 1);
            pixel.fillStyle = colour;
            pixel.fillRect(0, 0, 1, 1);
            const [r = 0, g = 0, b = 0] = pixel.getImageData(0, 0, 1, 1).data;
            return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
          };
          const ratio = (one: string, other: string) => {
            const [a, b] = [luminance(one), luminance(other)].sort((x, y) => y - x) as [number, number];
            return (a + 0.05) / (b + 0.05);
          };
          return [...document.querySelectorAll<SVGElement>("svg.k2-ill")].flatMap((svg) => {
            const scope = svg.closest<HTMLElement>(".k2-ui")!;
            const accent = getComputedStyle(svg.querySelector(".k2-ill-accent")!).stroke;
            // the places it stands on: the surface (paper), the tint of a front shape and the tint of a back shape
            const places = {
              surface: getComputedStyle(scope).getPropertyValue("--k2-surface").trim(),
              front: getComputedStyle(svg.querySelector(".k2-ill-front")!).fill,
              back: getComputedStyle(svg.querySelector(".k2-ill-back")!).fill,
            };
            const theme = scope.dataset.theme ?? "light";
            return Object.entries(places).flatMap(([place, colour]) => {
              const value = ratio(accent, colour);
              return value >= 3 ? [] : [`${scope.dataset.app} ${theme} on ${place}: ${value.toFixed(2)}:1`];
            });
          });
        });
        expect(below).toEqual([]);
      },
      1440,
      sheet,
    );
  });

test("in forced colours the picture leaves, and the title, the sentence and the way out stay", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.emulateMedia({ forcedColors: "active" });
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body><div class="k2-ui" style="position: fixed; inset: 0; display: flex; flex-direction: column">${empty}</div></body></html>`,
    );
    await settled(page);
    await page.locator("svg.k2-ill").waitFor({ state: "hidden" });
    for (const words of ["Dieser Ordner ist leer", "Zieh Dateien hierher oder lade sie hoch.", "Hochladen"])
      await page.getByText(words, { exact: true }).waitFor({ state: "visible" });
  } finally {
    await page.close();
  }
});

for (const width of [1440, 390])
  test(`an empty main page with an illustration stands in the middle, and assistive technology hears only its words at ${width} px`, async () => {
    await withPage(
      `<div class="k2-ui" style="position: fixed; inset: 0; display: flex; flex-direction: column">${empty}</div>`,
      async (page) => {
        const state = page.locator('[data-k2-part="Empty"]');
        const [own, picture] = await Promise.all([state.boundingBox(), state.locator("svg.k2-ill").boundingBox()]);
        expect(picture).toMatchObject({ width: 160, height: 120 });
        expect(Math.abs(picture!.x + 80 - (own!.x + own!.width / 2))).toBeLessThanOrEqual(1);
        expect(own!.height).toBeGreaterThan(600);
        const heard = await state.ariaSnapshot();
        // the title is a heading of level 2 by default, so a screen reader finds the state by its headings
        expect(heard).toContain('heading "Dieser Ordner ist leer" [level=2]');
        expect(heard).toContain('link "Hochladen"');
        expect(heard).not.toMatch(/img|graphics|svg/i);
      },
      width,
    );
  });

for (const width of [1440, 390])
  test(`the main action the floating button repeats stands in the state only where no floating button is, at ${width} px`, async () => {
    await withPage(
      `<div class="k2-ui" style="position: fixed; inset: 0; display: flex; flex-direction: column">${floating}</div>`,
      async (page) => {
        const main = page.getByRole("link", { name: "Hochladen", exact: true });
        await main.waitFor({ state: width < 1024 ? "hidden" : "visible" });
        // a way out of its own stays at every width
        await page.getByRole("link", { name: "Ordner anlegen", exact: true }).waitFor({ state: "visible" });
      },
      width,
    );
  });
