import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// The copy button of a fact stands on the first line of its value: its icon's middle on the middle of that line, with
// one line, with several and with a long value without a break, with the label above it or beside it, and while the
// value is on its way. A finger gets 44 px around it, and no other copy button's room reaches into that.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-facts-copy-line-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Facts } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }";

const items = ["kurz", "eine Zeile\nzweite Zeile\ndritte Zeile", "f".repeat(160), "noch eine"].map((value, index) => ({
  label: `Wert ${index + 1}`,
  value,
  copy: value,
  mono: index === 2,
}));
/** Label above its value on the phone, beside it from 1024 px; `fixedLabels` keeps it beside at every width. */
const variants = { plain: {}, fixed: { fixedLabels: true }, loading: { loading: true }, ends: { fixedLabels: true } } as const;
const markup = Object.fromEntries(
  Object.entries(variants).map(([name, props]) => [
    name,
    renderToString(() =>
      createComponent(Facts, { ...props, items: name === "ends" ? items.map((item) => ({ ...item, end: "12 €" })) : items }),
    ),
  ]),
);

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** `control`: the height of a small control, 48 px in a touch workspace. */
for (const [width, touch, control] of [
  [390, true, 28],
  [390, true, 48],
  [390, false, 28],
  [1440, false, 28],
  [1440, true, 28],
] as const)
  test(`${width} px, ${touch ? "touch" : "mouse"}, a button of ${control} px: the icon on the value's first line`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: width < 500 });
    const errors = pageErrors(page);
    try {
      for (const [name, facts] of Object.entries(markup)) {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div style="--k2-h-control-small: ${control}px; --k2-edge: 16px">${facts}</div></body></html>`,
        );
        await settled(page);
        const read = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".k2-fact-main > .k2-btn")].map((button) => {
            const value = button.parentElement!.querySelector<HTMLElement>(".k2-fact-value")!;
            const icon = button.querySelector(".ti")!.getBoundingClientRect();
            // the first line of the value: its line box starts at the value's top
            const line = value.getBoundingClientRect().top + Number.parseFloat(getComputedStyle(value).lineHeight) / 2;
            const box = button.getBoundingClientRect();
            const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
            // where a finger still reaches this button: 22 px from its middle, up, down and to the sides (measured 1 px inside)
            const reaches = [
              [0, -21],
              [0, 21],
              [-21, 0],
              [21, 0],
            ].every(([dx, dy]) => button.contains(document.elementFromPoint(x + dx!, y + dy!)));
            return { off: icon.top + icon.height / 2 - line, reaches, overflows: document.documentElement.scrollWidth > innerWidth };
          }),
        );
        expect(read, name).toHaveLength(items.length);
        for (const [index, { off, reaches, overflows }] of read.entries()) {
          const at = `${name}, value ${index + 1}`;
          expect(Math.abs(off), at).toBeLessThanOrEqual(0.5);
          if (touch) expect(reaches, at).toBe(true);
          expect(overflows, at).toBe(false);
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
