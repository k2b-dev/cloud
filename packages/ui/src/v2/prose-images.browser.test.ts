import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { measureV2Layout } from "./testing";

// Reading text with `images` (#4546, a Spaces task's description): an image of this site loads and is at most as wide
// as the text; an image of another site shows its words and asks that site for nothing.

const root = mkdtempSync(resolve(tmpdir(), "k2-v2-prose-images-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Prose } = await import("./content");
const { createComponent } = await import("solid-js");
const { renderToString } = await import("solid-js/web");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const markdown = "Der Grundriss der Werkstatt:\n\n![Grundriss](/api/spaces/files/plan)\n\n![Zähler](https://tracker.example/pixel.png)";
// a plan far wider than any text: 1600 × 400
const plan = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="400"><rect width="1600" height="400" fill="#c7d2fe"/></svg>';

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`at ${width}: an image of this site shows at most as wide as the text, one of another site asks it for nothing`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = pageErrors(page);
    const elsewhere: string[] = [];
    try {
      const prose = renderToString(() => createComponent(Prose, { markdown, images: true }));
      await page.route("https://tracker.example/**", (route) => {
        elsewhere.push(route.request().url());
        return route.abort();
      });
      await page.route("http://cloud.test/**", (route) =>
        new URL(route.request().url()).pathname === "/api/spaces/files/plan"
          ? route.fulfill({ contentType: "image/svg+xml", body: plan })
          : route.fulfill({
              contentType: "text/html",
              body:
                `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head>` +
                `<body style="margin:0"><div class="k2-ui"><section class="k2-pane" data-k2-part="Pane" aria-label="Aufgabe"><div class="k2-scroll">${prose}</div></section></div></body></html>`,
            }),
      );
      await page.goto("http://cloud.test/app/spaces");
      await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>(".k2-prose img");
        return image?.complete === true && image.naturalWidth > 0;
      });
      await settled(page);
      const found = await page.evaluate(() => {
        const text = document.querySelector(".k2-prose")!;
        const image = document.querySelector<HTMLImageElement>(".k2-prose img")!;
        const box = image.getBoundingClientRect();
        const style = getComputedStyle(text);
        const inner = text.getBoundingClientRect().width - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
        return {
          images: document.querySelectorAll(".k2-prose img").length,
          words: text.textContent?.includes("Zähler"),
          within: box.width <= inner + 0.5,
          ratio: Math.round((box.width / box.height) * 10) / 10,
        };
      });
      expect(found).toEqual({ images: 1, words: true, within: true, ratio: 4 });
      expect(elsewhere).toEqual([]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
