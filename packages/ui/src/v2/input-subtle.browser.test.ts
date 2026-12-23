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
      ] as const,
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

test("a subtle input fits a dense cell only as its direct child, including in an application's own table", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><style>${css}</style><body class="k2-ui"><div id="root"></div><table><tbody><tr><td></td></tr></tbody></table></body>`,
    );
    await page.addScriptTag({ content: client });
    const field = page.locator('[data-k2-part="Input"]').first();
    await settled(page);
    const before = await appearance(field);
    await field.evaluate((input) => document.querySelector("td")?.append(input));
    const cell = page.locator('td > [data-k2-part="Input"]');
    await cell.locator("input").focus();
    await settled(page);
    expect(await cell.evaluate((input) => getComputedStyle(input).borderRadius)).toBe("0px");
    expect((await appearance(cell)).ring).toContain("inset");
    const dense = await cell.evaluate((input) => Number.parseFloat(getComputedStyle(input).getPropertyValue("--k2-h-dense")));
    expect((await cell.boundingBox())?.height).toBe(dense - 1);
    await cell.evaluate((input) => {
      const wrapper = document.createElement("div");
      input.replaceWith(wrapper);
      wrapper.append(input);
    });
    expect((await page.locator("td .k2-input").boundingBox())?.height).toBe(before.geometry[1]);
  } finally {
    await page.close();
  }
});

test("an inline record value commits once editing ends and its choice stays subtle after opening", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<!doctype html><style>${css}</style><body class="k2-ui"><div id="root"></div></body>`);
    await page.addScriptTag({ content: client });
    const input = page.locator("#subtle");
    await input.fill("29,30");
    expect(await page.title()).toBe("");
    await input.press("Tab");
    expect(await page.title()).toBe("29,30");
    const trigger = page.getByRole("combobox", { name: "Zustand" });
    expect(await trigger.getAttribute("data-variant")).toBe("subtle");
    const decoration = () => trigger.locator(".k2-input-value").evaluate((el) => getComputedStyle(el).textDecorationLine);
    await trigger.blur();
    await settled(page);
    expect(await decoration()).toBe("underline");
    await trigger.click();
    await settled(page);
    expect(await decoration()).toBe("none");
    await page.getByRole("option", { name: "Gebraucht" }).click();
    await page.mouse.move(0, 0);
    await trigger.blur();
    expect(await trigger.getAttribute("data-variant")).toBe("subtle");
    await settled(page);
    expect(await decoration()).toBe("underline");
    expect(await trigger.evaluate((el) => getComputedStyle(el).borderTopColor)).toBe("rgba(0, 0, 0, 0)");
  } finally {
    await page.close();
  }
});
