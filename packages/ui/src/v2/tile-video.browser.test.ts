import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tile-video.client";

// A media tile's video (`Tile` `video`): its first frame becomes the picture, named in the browser only and read from
// the video's start; the symbol stands until the frame shows and stays for a video the browser cannot read; the
// file's type stays on the corner, and a press on the picture opens the tile.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const reel = new Uint8Array(readFileSync(resolve(import.meta.dir, "../../test/media/portrait-180x320.webm")));
const photo = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#7c8b74"/></svg>`;
const origin = "http://k2.test";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tile-video.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test(`${viewport.width}: a video's first frame is its tile's picture, and a video that cannot be read keeps the symbol`, async () => {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    const asked: string[] = [];
    await page.route(`${origin}/**`, (route) => {
      const url = new URL(route.request().url());
      asked.push(url.pathname);
      if (url.pathname === "/")
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        });
      if (url.pathname === "/media/reel.webm") {
        // a media server answers ranges, as WebKit's player (GStreamer) asks for them
        const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
        const headers = { "accept-ranges": "bytes" };
        if (!range) return route.fulfill({ contentType: "video/webm", headers, body: Buffer.from(reel) });
        const start = Number(range[1]);
        const end = Math.min(range[2] ? Number(range[2]) : reel.length - 1, reel.length - 1);
        return route.fulfill({
          status: 206,
          contentType: "video/webm",
          headers: { ...headers, "content-range": `bytes ${start}-${end}/${reel.length}` },
          body: Buffer.from(reel.subarray(start, end + 1)),
        });
      }
      if (url.pathname === "/media/broken.mov") return route.fulfill({ contentType: "video/quicktime", body: "This is no video at all." });
      if (url.pathname === "/media/photo.svg") return route.fulfill({ contentType: "image/svg+xml", body: photo });
      return route.fulfill({ status: 404 });
    });
    try {
      await page.goto(`${origin}/`);
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      const tile = (title: string) =>
        page.locator(".k2-tiles > .k2-tile").filter({ has: page.getByRole("button", { name: title, exact: true }) });
      const reelTile = tile("Rundgang Halle B.webm");
      await reelTile.locator('[data-k2-part="Mark"][data-image="shown"] > video').waitFor();
      await settled(page);
      // the frame lies over the symbol in the picture's place, read from the video's start, and the type stays on top
      const reelMark = await reelTile.locator('[data-k2-part="Mark"]').evaluate((mark) => {
        const video = mark.querySelector("video")!;
        const kind = mark.querySelector<HTMLElement>(".k2-mk-kind")!;
        const box = mark.getBoundingClientRect();
        const frame = video.getBoundingClientRect();
        const corner = kind.getBoundingClientRect();
        const top = document.elementFromPoint(corner.left + corner.width / 2, corner.top + corner.height / 2);
        return {
          src: video.getAttribute("src"),
          ready: video.readyState >= 2,
          frame: [frame.width, frame.height].map(Math.round),
          box: [box.width, box.height].map(Math.round),
          ratio: Math.round((box.width / box.height) * 100) / 100,
          kindOnTop: top === kind || kind.contains(top),
          hidden: video.getAttribute("aria-hidden"),
          focusable: video.tabIndex,
        };
      });
      expect(reelMark).toEqual({
        src: "/media/reel.webm#t=0.001",
        ready: true,
        frame: reelMark.box,
        box: reelMark.box,
        ratio: 1.33,
        kindOnTop: true,
        hidden: "true",
        focusable: -1,
      });
      // a video the browser cannot read leaves its symbol and draws nothing over it
      const brokenMark = tile("Kaputt.mov").locator('[data-k2-part="Mark"]');
      await page.waitForFunction(() =>
        [...document.querySelectorAll('[data-k2-part="Mark"][data-image="failed"]')].some((mark) => !mark.querySelector("video")),
      );
      await brokenMark.locator(".k2-icon").waitFor({ state: "visible" });
      expect(await brokenMark.locator("video").count()).toBe(0);
      // a press on the picture (the frame) opens the tile, as on a photo
      const picture = (await reelTile.locator('[data-k2-part="Mark"]').boundingBox())!;
      await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2);
      expect(await page.evaluate(() => window.__k2VideoTilePresses)).toEqual({ reel: 1 });
      expect(asked).toContain("/media/reel.webm");
      // the grid's columns: tiles of at least 160 px where they fit; in a column too narrow for three of them (a
      // detail's 440 px) three still share a row, and on the phone two
      const columns = () =>
        page.locator('[data-k2-part="Tiles"]').evaluate((grid) =>
          getComputedStyle(grid)
            .gridTemplateColumns.split(" ")
            .map((width) => Math.round(Number.parseFloat(width))),
        );
      await settled(page);
      const wide = await columns();
      if (viewport.width === 390) expect(wide.length).toBe(2);
      else {
        expect(wide.length).toBeGreaterThan(3);
        expect(Math.min(...wide)).toBeGreaterThanOrEqual(160);
        await page.locator('[data-k2-part="Tiles"]').evaluate((grid) => {
          grid.style.width = "440px";
        });
        await settled(page);
        const narrow = await columns();
        expect(narrow.length).toBe(3);
        expect(Math.min(...narrow)).toBeLessThan(160);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
