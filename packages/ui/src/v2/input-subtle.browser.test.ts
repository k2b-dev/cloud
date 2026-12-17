import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser, Locator } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(new URL("./v2.css", import.meta.url), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-input-subtle.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const appearance = (field: Locator) =>
  field.evaluate((frame) => {
    const style = getComputedStyle(frame);
    const control = frame.querySelector("input,textarea");
    if (!control) throw new Error("Missing control");
    const text = getComputedStyle(control);
    const box = frame.getBoundingClientRect();
    const inner = control.getBoundingClientRect();
    return {
      geometry: [
        box.width,
        box.height,
        inner.x - box.x,
        inner.y - box.y,
        inner.width,
        inner.height,
        text.fontSize,
        text.lineHeight,
        text.textAlign,
      ],
      border: style.borderTop,
      ring: style.boxShadow,
      background: style.backgroundColor,
      line: text.textDecorationLine,
      dash: text.textDecorationStyle,
    };
  });

for (const width of [390, 1440])
  test(`subtle at ${width}: hover and focus match Input and keep the text in place`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><style>${css} #root{padding:16px;display:grid;gap:12px}</style><body class="k2-ui"><div id="root"></div></body>`,
      );
      await page.addScriptTag({ content: client });
      await settled(page);
      const fields = page.locator('[data-k2-part="Input"]');
      expect(await fields.count()).toBe(12);
      for (let i = 0; i < 6; i++) {
        const field = fields.nth(i),
          normal = fields.nth(i + 6);
        const control = field.locator("input,textarea");
        const rest = await appearance(field);
        const plain = await appearance(normal);
        if (i >= 3) {
          expect(rest).toEqual(plain);
          continue;
        }
        expect(rest.line).toBe("underline");
        expect(rest.dash).toBe("dashed");
        expect(rest.border).toContain("rgba(0, 0, 0, 0)");
        expect(rest.geometry).toEqual(plain.geometry);
        await hoverInPlace(field);
        await settled(page);
        expect(await appearance(field)).toEqual(plain);
        await normal.locator("input,textarea").focus();
        await settled(page);
        const focused = await appearance(normal);
        expect(focused.ring).not.toBe("none");
        if (i === 0) await field.getByText("€").click();
        else await control.focus();
        await page.mouse.move(0, 0);
        await settled(page);
        expect(await control.evaluate((e) => document.activeElement === e)).toBe(true);
        expect(await appearance(field)).toEqual(focused);
        await control.blur();
        await settled(page);
        expect(await appearance(field)).toEqual(rest);
      }
      const unit = fields.first().getByText("€");
      const line = () => unit.evaluate((el) => getComputedStyle(el, "::after").borderBottomStyle);
      expect(await line()).toBe("dashed");
      const first = fields.first().locator("input");
      await first.focus();
      await settled(page);
      expect(await line()).toBe("none");
      await first.fill("");
      await first.press("Tab");
      await settled(page);
      expect((await appearance(fields.first())).line).toBe("none");
      expect((await appearance(fields.first())).border).toBe((await appearance(fields.nth(6))).border);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20000);
