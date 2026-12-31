import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../packages/ui/test/browser";
import { lateIcons, showIcons, versionedIconFont } from "./icon-font.test-fixture";
import { buildTablerIconAssets } from "./tabler-assets";

let output: string | undefined;
let browser: Browser;
let css: Buffer;

// Share process and asset setup; each viewport spends its budget on its own layout.
beforeAll(async () => {
  output = await mkdtemp(join(tmpdir(), "cloud-tabler-box-"));
  await buildTablerIconAssets(output);
  css = await readFile(join(output, "tabler-icons.css"));
  expect(css.toString()).toMatch(/url\(\/public\/fonts\/tabler-icons-[a-f0-9]{64}\.woff2\)/);
  browser = await launchBrowser();
}, 30_000);

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    if (output) await rm(output, { recursive: true, force: true });
  }
});

// Exercise the actual font CSS and WOFF2 that Core ships, with the font held back.
// Width and adjacent label position must be identical before and after glyphs arrive.
for (const [device, width] of [
  ["phone", 390],
  ["desktop", 1440],
] as const) {
  test(`late icon fonts preserve icon boxes and adjacent labels on ${device}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested!: () => void;
    const fontRequested = new Promise<void>((resolve) => {
      requested = resolve;
    });
    await page.route("http://font-box.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith(".woff2")) {
        requested();
        await held;
        return route.fulfill({ contentType: "font/woff2", path: join(output!, path.slice("/public/".length)) });
      }
      if (path.endsWith(".css")) return route.fulfill({ contentType: "text/css", body: css });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/tabler.css"><style>body{font:16px/1.5 Arial}p{display:flex;align-items:center;gap:8px}.ti{font-size:24px}</style><p><i class="ti ti-home" aria-hidden="true"></i><span>Start</span></p><p><i class="ti ti-message" aria-hidden="true"></i><span>Chat</span></p><p><i class="ti ti-settings" aria-hidden="true"></i><span>Settings</span></p>`,
      });
    });
    try {
      await page.goto("http://font-box.test/", { waitUntil: "domcontentloaded" });
      await fontRequested;
      const geometry = () =>
        // settled: Measure reserved boxes while the real icon font is held, then after its load promise resolves.
        page.evaluate(() =>
          [...document.querySelectorAll("i, span")].map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return { x, y, width, height };
          }),
        );
      // The states of the icon font faces the page asked for; a split font leaves the faces it does not use unloaded.
      const fontStatus = () =>
        page.evaluate(() => {
          const statuses = new Set<FontFaceLoadStatus>();
          document.fonts.forEach((face) => {
            if (face.family === "tabler-icons" && face.status !== "unloaded") statuses.add(face.status);
          });
          return [...statuses];
        });
      // The face that keeps the places empty stands in the stylesheet, so it may be there already.
      expect(await fontStatus()).toContain("loading");
      const before = await geometry();
      expect(before.filter((_, index) => index % 2 === 0).map((box) => box.width)).toEqual([24, 24, 24]);
      release();
      await settled(page);
      await page.evaluate(async () => {
        // Split faces can be discovered on the next layout after the first face arrives.
        const glyphs = [...document.querySelectorAll(".ti")]
          .map((icon) => getComputedStyle(icon, "::before").content.slice(1, -1))
          .join("");
        await document.fonts.load("24px tabler-icons", ` ${glyphs}`);
        await document.fonts.ready;
      });
      expect(await fontStatus()).toEqual(["loaded"]);
      expect(await geometry()).toEqual(before);
    } finally {
      release();
      await page.close();
    }
  });
}

test("a page that stays open while an update removes its font files still shows icons for the first time", async () => {
  const page = await browser.newPage();
  let updated = false;
  const asked: string[] = [];
  await page.route("http://font-box.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".css")) return route.fulfill({ contentType: "text/css", body: css });
    if (!path.endsWith(".woff2"))
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><link rel="stylesheet" href="/tabler.css"><i class="ti ti-home"></i>',
      });
    if (updated) asked.push(path);
    if (updated && versionedIconFont.test(path)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ contentType: "font/woff2", path: join(output!, path.slice("/public/".length)) });
  });
  try {
    await page.goto("http://font-box.test/");
    await page.evaluate(() => document.fonts.ready);
    updated = true;
    expect(await showIcons(page, lateIcons)).toEqual(lateIcons.map(() => true));
    // Its own files were gone, so this page did not have the icons from before.
    expect(asked.filter((path) => versionedIconFont.test(path)).length).toBeGreaterThan(1);
    expect(asked).toContain("/public/fonts/tabler-icons-complete.woff2");
  } finally {
    await page.close();
  }
}, 30_000);
