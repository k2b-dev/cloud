import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-whole-pixel.client";
import { measureV2Layout } from "./testing";

// Framed parts on whole device pixels (test/v2-whole-pixel.client.tsx, measureV2Layout `pixel`): a Dialog and a Toast
// centred in a window of an odd width, Steps and Cells in equal columns of a pane whose width divides into fractions.
// A frame's edge on a fraction of a device pixel smears its line over two, or gives its sides unequal widths.
// Chromium and WebKit, DPR 1 and 2.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-whole-pixel.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// windows and columns of odd widths: 1001 / 5 steps and / 3 cells, a centred box of an even width in an odd window
for (const [width, column] of [
  [1441, 1001],
  [391, 391],
] as const)
  for (const deviceScaleFactor of [1, 2])
    for (const overlay of [undefined, "dialog", "toast"] as const)
      test(`${width} px, column ${column}, DPR ${deviceScaleFactor}${overlay ? `, ${overlay}` : ""}: every frame on whole device pixels`, async () => {
        const phone = width < 1024;
        const context = await browser.newContext({
          viewport: { width, height: 800 },
          deviceScaleFactor,
          isMobile: phone,
          hasTouch: phone,
        });
        const page = await context.newPage();
        page.setDefaultTimeout(2000);
        const errors = pageErrors(page);
        try {
          await page.setContent(
            `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root" style="width: ${column}px"></div></body></html>`,
          );
          await page.evaluate((open) => (window.__k2Overlay = open), overlay);
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          if (overlay === "dialog") await page.locator('[role="dialog"]').waitFor();
          if (overlay === "toast") {
            await page.getByRole("region", { name: "Benachrichtigungen" }).getByText("Lieferung 4711 angenommen").waitFor();
          }
          const { pixel } = await measureV2Layout(page);
          expect(pixel).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 30_000);

// The rule against the real pixels: framed boxes placed by layout, by a move and by both, each on whole pixels or on a
// fraction (a grey pixel across a frame line in the screenshot is a smear). In Chromium the rule names exactly the
// smeared boxes; WebKit smears a subset of them. A moved box that paints nothing is never named, and the measurement
// leaves every inline style as it was (a transition written as one longhand included).
const controls = [
  { probe: "layout-half", style: "left: 100.5px; top: 20.5px" },
  { probe: "move-half", style: "left: 100px; top: 60px; translate: 0.5px 0.5px" },
  { probe: "move-whole", style: "left: 100px; top: 100px; translate: 1px 1px" },
  { probe: "layout-half-move-whole", style: "left: 100.5px; top: 140.5px; translate: 1px 1px" },
  { probe: "layout-half-move-half", style: "left: 100.5px; top: 180.5px; translate: 0.5px 0.5px" },
  { probe: "move-quarter", style: "left: 100px; top: 220px; transform: translate(0.25px, 0.25px)" },
  { probe: "centred-odd", style: "left: 50%; top: 260px; width: 41px; translate: -50%" },
  { probe: "centred-even", style: "left: 50%; top: 300px; width: 40px; translate: -50%" },
  { probe: "wrapper-half", style: "left: 100px; top: 340px; translate: 0.5px 0.5px", wrapper: true },
  // half of a content box 39 px wide (42 less its frame and a 1 px padding): the border box would give a whole 21
  {
    probe: "content-box-half",
    style: "left: 100px; top: 380px; width: 42px; padding-right: 1px; transform-box: content-box; translate: -50%",
  },
] as const;

for (const deviceScaleFactor of [1, 2])
  test(`DPR ${deviceScaleFactor}: the pixel rule names exactly the moved boxes the screen smears`, async () => {
    const context = await browser.newContext({ viewport: { width: 401, height: 420 }, deviceScaleFactor });
    const page = await context.newPage();
    try {
      const frame = "position: absolute; box-sizing: border-box; width: 40px; height: 20px; border: 1px solid #000; background: #fff";
      const boxes = controls
        .map((control) =>
          "wrapper" in control
            ? `<div data-probe="${control.probe}" style="position: absolute; width: 40px; height: 20px; ${control.style}"><div data-paint style="${frame}; left: 0; top: 0"></div></div>`
            : `<div data-probe="${control.probe}" data-paint style="${frame}; ${control.style}"></div>`,
        )
        .join("");
      // Never named: a moved box that paints nothing (with a transition of its own written as one longhand), moved words
      // alone, moved words whose framed part and input are not shown, and a moved box whose only framed part is
      // transparent, clipped away entirely or without size. Always named: a moved box that draws only an outline, one
      // whose part draws it, a hidden moved box with a part shown again inside, and one whose `::before` draws only an
      // outline.
      const blank = [
        `<div data-probe="blank" data-extra style="position: absolute; left: 200px; top: 20px; width: 20px; height: 20px; translate: 0.5px; transition-duration: 200ms"></div>`,
        `<span data-probe="words" data-extra style="position: absolute; left: 200px; top: 60px; translate: -50%">1.</span>`,
        `<span data-probe="hidden-frame" data-extra style="position: absolute; left: 200px; top: 100px; translate: 0.25px">Text<span style="display: none; border: 1px solid #000">x</span><input type="hidden" name="h"></span>`,
        `<div data-probe="outline" data-extra style="position: absolute; left: 260px; top: 20px; width: 20px; height: 10px; translate: 0.25px; outline: 1px solid #000"></div>`,
        `<div data-probe="outline-part" data-extra style="position: absolute; left: 260px; top: 60px; width: 20px; height: 10px; translate: 0.25px"><span style="outline: 1px solid #000">a</span></div>`,
        `<div data-probe="opacity-part" data-extra style="position: absolute; left: 200px; top: 140px; width: 20px; height: 10px; translate: 0.25px"><div style="opacity: 0; width: 10px; height: 5px; border: 1px solid #000"></div></div>`,
        `<div data-probe="clipped-part" data-extra style="position: absolute; left: 200px; top: 180px; width: 20px; height: 10px; overflow: hidden; translate: 0.25px"><div style="position: relative; left: 40px; width: 10px; height: 5px; border: 1px solid #000"></div></div>`,
        `<div data-probe="empty-part" data-extra style="position: absolute; left: 200px; top: 220px; width: 20px; height: 10px; translate: 0.25px"><div style="width: 0; height: 0; background: #000"></div></div>`,
        `<div data-probe="visible-in-hidden" data-extra style="position: absolute; left: 260px; top: 100px; width: 20px; height: 10px; translate: 0.25px; visibility: hidden"><div style="visibility: visible; width: 10px; height: 5px; border: 1px solid #000"></div></div>`,
        `<div data-probe="pseudo-outline" data-extra style="position: absolute; left: 260px; top: 140px; width: 20px; height: 10px; translate: 0.25px"></div>`,
      ].join("");
      const pseudoCss = `[data-probe="pseudo-outline"]::before { content: ""; display: block; width: 10px; height: 5px; outline: 1px solid #000; }`;
      await page.setContent(
        `<!doctype html><html><head><style>${css}</style><style>html, body { margin: 0; background: #fff; } ${pseudoCss}</style></head><body class="k2-ui">${boxes}${blank}</body></html>`,
      );
      await settled(page);
      const styles = () =>
        page.evaluate(() => [...document.querySelectorAll("[data-probe]")].map((element) => element.getAttribute("style")));
      const before = await styles();
      const { pixel } = await measureV2Layout(page);
      expect(await styles()).toEqual(before);
      const named: string[] = controls
        .map((control) => control.probe)
        .filter((probe) => pixel.some((line) => line.includes(`[data-probe="${probe}"]`)));
      const names = (probe: string) => pixel.some((line) => line.includes(`[data-probe="${probe}"]`));
      expect(["blank", "words", "hidden-frame", "opacity-part", "clipped-part", "empty-part"].filter(names)).toEqual([]);
      const shown = ["outline", "outline-part", "visible-in-hidden", "pseudo-outline"];
      expect(shown.filter(names)).toEqual(shown);
      // an engine that knows `transform-box: content-box` moves that box by half its content box
      const contentBox = await page.evaluate(
        () => getComputedStyle(document.querySelector('[data-probe="content-box-half"]')!).transformBox === "content-box",
      );
      const png = (await page.screenshot({ scale: "device" })).toString("base64");
      const smeared = await page.evaluate(
        async ({ png, scale }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d");
          if (!context) return [];
          context.drawImage(image, 0, 0);
          // a grey pixel across the left or the top frame line: the line covers parts of two device pixels
          const grey = (x: number, y: number) => {
            const red = context.getImageData(x, y, 1, 1).data[0]!;
            return red > 40 && red < 215;
          };
          return [...document.querySelectorAll("[data-probe]:not([data-extra])")]
            .filter((probe) => {
              const box = (probe.matches("[data-paint]") ? probe : probe.querySelector("[data-paint]"))!.getBoundingClientRect();
              const across = (from: number) => Array.from({ length: 6 * scale }, (_, step) => Math.floor((from - 3) * scale) + step);
              const left = across(box.left).some((x) => grey(x, Math.floor((box.top + 10) * scale)));
              const top = across(box.top).some((y) => grey(Math.floor((box.left + 20) * scale), y));
              return left || top;
            })
            .map((probe) => probe.getAttribute("data-probe") ?? "");
        },
        { png, scale: deviceScaleFactor },
      );
      // Chromium smears exactly the boxes moved by a fraction, wherever layout put them. WebKit puts a move of a half
      // pixel at DPR 1 on whole pixels too, so it smears fewer of them, never another one.
      if (browserName === "chromium") expect(named).toEqual(smeared);
      else expect(smeared.filter((probe) => !named.some((name) => name === probe))).toEqual([]);
      expect(named).toEqual(
        deviceScaleFactor === 1
          ? [
              "move-half",
              "layout-half-move-half",
              "move-quarter",
              "centred-odd",
              "wrapper-half",
              ...(contentBox ? ["content-box-half"] : []),
            ]
          : ["move-quarter"],
      );
    } finally {
      await context.close();
    }
  }, 30_000);
