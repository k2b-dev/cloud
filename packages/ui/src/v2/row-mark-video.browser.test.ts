import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-mark-video";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const clip = `data:video/webm;base64,${readFileSync(resolve(import.meta.dir, "../../test/media/portrait-180x320.webm"), "base64")}`;
const fixture = "v2-row-mark-video.tsx";
const root = mkdtempSync(resolve(tmpdir(), "k2-row-mark-"));
let browser: Browser;
let client: string;
let sent: { html: string; script: string };
beforeAll(async () => {
  const server = resolve(root, "server.js");
  await Bun.write(server, await bundleV2Entry(fixture, "ssr"));
  const { render }: typeof import("../../test/v2-row-mark-video") = await import(server);
  sent = render(clip);
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry(fixture, "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { force: true, recursive: true });
});

for (const width of [1440, 390])
  test(`${width}: a video mark keeps the row's one target through hydration, loading, failure and reuse`, async () => {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone });
    const errors = pageErrors(page);
    page.setDefaultTimeout(3000);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1">${sent.script}<style>${css}</style><style>body{margin:0}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui" data-theme="${phone ? "dark" : "light"}"><div id="root">${sent.html}</div></body></html>`,
      );
      const row = page.getByRole("listitem").first();
      const mark = row.locator(".k2-mk");
      const link = page.getByRole("link", { name: "Rundgang" });
      const size = phone ? 40 : 32;
      const gaps = () =>
        row.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const open = element.querySelector("a");
          const other = new Set<string>();
          const check = (x: number, y: number) => {
            const hit = document.elementFromPoint(x, y);
            if (hit !== open) other.add(hit?.className || hit?.tagName || "outside");
          };
          for (let x = Math.ceil(box.left); x < Math.floor(box.right); x++) check(x, box.top + box.height / 2);
          const kind = element.querySelector(".k2-mk-kind")?.getBoundingClientRect();
          if (kind) check(kind.left + kind.width / 2, kind.top + kind.height / 2);
          return [...other];
        });
      await settled(page);
      expect(await gaps()).toEqual([]);
      expect(await mark.locator("video[src]").count()).toBe(0);
      await mark.locator(".ti-player-play").waitFor({ state: "visible" });
      await mark.locator("video").waitFor({ state: "hidden" });
      expect(await mark.boundingBox()).toMatchObject({ width: size, height: size });
      const before = await row.boundingBox();
      expect(before?.height).toBe(phone ? 56 : 44);
      await page.evaluate((url) => {
        window.__clip = url;
      }, clip);
      await page.addScriptTag({ content: client });
      await waitInPage(
        page,
        "video mark did not load",
        () => document.querySelector('.k2-mk[data-image="shown"] video'),
        () => errors,
      );
      await settled(page);
      expect(await row.boundingBox()).toEqual(before);
      expect(await mark.locator("video").boundingBox()).toEqual(await mark.boundingBox());
      expect(await gaps()).toEqual([]);
      const frame = await mark.evaluate((element) => {
        const video = element.querySelector("video")!;
        return {
          ready: video.readyState >= 2,
          start: video.src.endsWith("#t=0.001"),
          silent: video.muted && video.paused && video.playsInline,
          preload: video.preload,
          hidden: video.getAttribute("aria-hidden"),
          tabIndex: video.tabIndex,
        };
      });
      expect(frame).toEqual({ ready: true, start: true, silent: true, preload: "metadata", hidden: "true", tabIndex: -1 });
      const press = async () => {
        const box = (await mark.boundingBox())!;
        const middle = [box.x + box.width / 2, box.y + box.height / 2] as const;
        if (phone) await page.touchscreen.tap(...middle);
        else await page.mouse.click(...middle);
      };
      await press();
      expect(await page.evaluate(() => window.__rowOpens)).toBe(1);
      // Changing only the caption keeps the frame. A late event from the old URL cannot settle the next one.
      const replaced = await page.evaluate(() => {
        const old = document.querySelector("video")!;
        window.__replaceMark({ icon: "player-play", video: window.__clip, kind: "2:14" });
        const kept = old === document.querySelector("video");
        window.__replaceMark({ icon: "video", video: "data:video/webm;base64,AAAA", kind: "MOV" });
        old.dispatchEvent(new Event("loadeddata"));
        return { kept, state: document.querySelector(".k2-mk")?.getAttribute("data-image") };
      });
      expect(replaced).toEqual({ kept: true, state: "" });
      await row.locator('.k2-mk[data-image="failed"] .ti-video').waitFor();
      expect(await mark.locator("video").count()).toBe(0);
      expect(await mark.textContent()).toBe("MOV");
      expect(await gaps()).toEqual([]);
      await press();
      expect(await page.evaluate(() => window.__rowOpens)).toBe(2);
      await link.focus();
      await page.evaluate(() => {
        const image = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
        window.__replaceMark({ icon: "photo", image, video: window.__clip });
      });
      await row.locator('.k2-mk[data-image="shown"] img').waitFor();
      expect(await mark.locator("video").count()).toBe(0);
      expect(await gaps()).toEqual([]);
      await page.evaluate(() => window.__replaceMark({ icon: "photo", image: "data:image/png;base64,AAAA", video: window.__clip }));
      await row.locator('.k2-mk[data-image="failed"] .ti-photo').waitFor();
      expect(await mark.locator("img,video").count()).toBe(0);
      await page.evaluate(() => window.__replaceMark({ icon: "player-play", video: window.__clip }));
      await row.locator('.k2-mk[data-image="shown"] video').waitFor();
      expect(await link.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.keyboard.press("Enter");
      expect(await page.evaluate(() => window.__rowOpens)).toBe(3);
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("#archive");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
