import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { tableWithDeeds } from "../../test/row-deeds-previous-release-fixture";

// The "…" and the actions of a table's row have had another markup since #7612. An application on an older release than Core
// draws them as before (test/row-deeds-previous-release-fixture.ts) with the newer stylesheet, and a person sees no
// difference: each has the size, the place and the colours that the stylesheet before #7612 gave it, in every state.

const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));
const testCss = "body { margin: 0; --k2-app: #0f766e; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The size of a control, the place of its middle and its symbol's middle in the cell, its corners, its colours and its focus ring. */
const look = (page: Page, control: string) =>
  page
    .locator("tbody tr")
    .nth(1)
    .locator(control)
    .evaluate((element) => {
      const cell = element.closest("td")!.getBoundingClientRect();
      const symbol = element.querySelector(".k2-icon")!;
      const round = (value: number) => Math.round(value * 10) / 10;
      const middle = (box: DOMRect) => `${round(box.x + box.width / 2 - cell.x)} ${round(box.y + box.height / 2 - cell.y)}`;
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      // a colour as the screen shows it: the browsers write a mixed one in different ways
      const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
      const shown = (colour: string) => {
        pen.clearRect(0, 0, 1, 1);
        pen.fillStyle = "#fff";
        pen.fillRect(0, 0, 1, 1);
        pen.fillStyle = colour;
        pen.fillRect(0, 0, 1, 1);
        return [...pen.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(" ");
      };
      // the ring of the focus is a shadow, and it lies over the cells beside the control only where that is positioned
      const ring = /^(.*\)) (.*)$/.exec(style.boxShadow);
      return {
        size: `${round(box.width)} ${round(box.height)}`,
        middle: middle(box),
        symbol: middle(symbol.getBoundingClientRect()),
        corners: style.borderRadius,
        ink: shown(getComputedStyle(symbol).color),
        ground: shown(style.backgroundColor),
        ring: ring ? `${shown(ring[1]!)} ${ring[2]} ${style.position}` : "",
      };
    });

const controls = {
  more: "[data-row-deeds]",
  approve: "[data-form=words] > .k2-act:first-child",
  reject: "[data-form=words] > .k2-act:last-child",
  keep: "[data-form=symbols] > .k2-act",
};
type Seen = Awaited<ReturnType<typeof look>>;
/** What the stylesheet before #7612 gave each control at rest, and what changes with the focus, under the pointer, pressed and with its menu open. */
const before: Record<
  keyof typeof controls,
  { rest: Seen; focus: Partial<Seen>; hover: Partial<Seen>; pressed: Partial<Seen>; open?: Partial<Seen> }
> = {
  more: {
    rest: { size: "43 39", middle: "22.5 19.5", symbol: "22.5 19.5", corners: "0px", ink: "98 102 111", ground: "255 255 255", ring: "" },
    focus: { ring: "216 227 251 0px 0px 0px 3px relative" },
    hover: { ink: "27 30 36", ground: "221 236 235" },
    pressed: { ink: "27 30 36", ground: "198 222 220" },
    open: { ink: "27 30 36", ground: "221 236 235" },
  },
  approve: {
    rest: { size: "120 39", middle: "61 19.5", symbol: "20 19.5", corners: "0px", ink: "18 69 67", ground: "255 255 255", ring: "" },
    focus: { ground: "221 236 235", ring: "37 99 235 0px 0px 0px 2px inset static" },
    hover: { ground: "221 236 235" },
    pressed: { ink: "27 30 36", ground: "198 222 220" },
  },
  reject: {
    rest: { size: "119 39", middle: "180.5 19.5", symbol: "141 19.5", corners: "0px", ink: "138 29 30", ground: "255 255 255", ring: "" },
    focus: { ground: "245 223 223", ring: "37 99 235 0px 0px 0px 2px inset static" },
    hover: { ground: "245 223 223" },
    pressed: { ink: "27 30 36", ground: "238 201 201" },
  },
  keep: {
    rest: { size: "44 39", middle: "23 19.5", symbol: "23 19.5", corners: "0px", ink: "98 102 111", ground: "255 255 255", ring: "" },
    focus: { ink: "27 30 36", ground: "221 236 235", ring: "37 99 235 0px 0px 0px 2px inset static" },
    hover: { ink: "18 69 67", ground: "221 236 235" },
    pressed: { ink: "27 30 36", ground: "198 222 220" },
  },
};

test.each(Object.keys(controls) as (keyof typeof controls)[])(
  "the markup from before #7612 looks as it did: %s",
  async (name) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 760 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui">${tableWithDeeds}</body></html>`,
      );
      await settled(page);
      const { rest, focus, hover, pressed, open } = before[name];
      const control = page.locator("tbody tr").nth(1).locator(controls[name]);
      expect(await look(page, controls[name])).toEqual(rest);
      await control.focus();
      await settled(page);
      expect(await look(page, controls[name])).toEqual({ ...rest, ...focus });
      await control.blur();
      await hoverInPlace(control);
      await settled(page);
      expect(await look(page, controls[name])).toEqual({ ...rest, ...hover });
      await page.mouse.down();
      await settled(page);
      expect(await look(page, controls[name])).toEqual({ ...rest, ...pressed });
      await page.mouse.up();
      await page.mouse.move(700, 700);
      if (open) {
        await page
          .locator("tbody tr")
          .nth(1)
          .evaluate((row) => row.setAttribute("data-menu-open", ""));
        await settled(page);
        expect(await look(page, controls[name])).toEqual({ ...rest, ...open });
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  20_000,
);
