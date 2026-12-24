import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Browser, Locator, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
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

const withPage = async (run: (page: Page) => Promise<void>, { width = 1440, touch = false, body = "" } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css} #root{padding:16px;display:grid;gap:12px}</style><body class="k2-ui"><div id="root"></div>${body}</body>`,
    );
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** A colour of the sheet, as computed styles write it. */
const token = (page: Page, value: string) =>
  page.evaluate((colour) => {
    const probe = document.createElement("i");
    probe.style.color = colour;
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  }, value);

const clear = "rgba(0, 0, 0, 0)";

/** Where the text of a field stands and how it is set; `look` is the frame around it. */
const appearance = (field: Locator) =>
  field.evaluate((frame) => {
    const control = frame.querySelector("input, textarea, .k2-input-value");
    if (!control) throw new Error("Missing control");
    const box = frame.getBoundingClientRect();
    const inner = control.getBoundingClientRect();
    const type = getComputedStyle(control);
    const style = getComputedStyle(frame);
    const pencil = frame.querySelector(".k2-input-pencil");
    const mark = pencil?.getBoundingClientRect();
    return {
      text: {
        frame: [box.x, box.y, box.width, box.height],
        control: [inner.x, inner.y, inner.width, inner.height],
        font: [type.fontFamily, type.fontSize, type.fontWeight, type.lineHeight, type.letterSpacing, type.textAlign],
      },
      look: { border: style.borderTopColor, width: style.borderTopWidth, ring: style.boxShadow, background: style.backgroundColor },
      line: [type.textDecorationLine, getComputedStyle(frame.querySelector(".k2-input-end") ?? frame, "::after").content],
      pencil: pencil && getComputedStyle(pencil).display !== "none" ? getComputedStyle(pencil).opacity : undefined,
      // the pencil stands inside the frame and beside the text, never on it
      apart: !mark || (mark.left >= box.left && mark.right <= box.right && (mark.left >= inner.right || mark.right <= inner.left)),
    };
  });

for (const width of [390, 1440])
  test(`subtle at ${width}: plain text at rest, a surface and a pencil on hover, the frame on focus, and the text never moves`, async () => {
    await withPage(
      async (page) => {
        const surface = await token(page, "var(--k2-n50)");
        const fields = page.locator('[data-k2-part="Input"]');
        expect(await fields.count()).toBe(12);
        for (let i = 0; i < 6; i++) {
          const field = fields.nth(i),
            normal = fields.nth(i + 6);
          const control = field.locator("input,textarea");
          const rest = await appearance(field);
          const plain = await appearance(normal);
          expect(rest.line).toEqual(["none", "none"]);
          expect(rest.text.font).toEqual(plain.text.font);
          expect(rest.text.frame.slice(2)).toEqual(plain.text.frame.slice(2));
          expect(rest.pencil).toBe(i === 4 ? undefined : "0");
          expect(rest.apart).toBe(true);
          if (i >= 3) {
            // blank, disabled, wrong: the ordinary field
            expect(rest.look).toEqual(plain.look);
            continue;
          }
          expect(rest.look).toEqual({ border: clear, width: "1px", ring: "none", background: clear });
          const words = await control.screenshot();
          await hoverInPlace(field);
          await settled(page);
          const hovered = await appearance(field);
          expect(hovered.text).toEqual(rest.text);
          expect(hovered.look).toEqual({ ...rest.look, background: surface });
          expect(hovered.pencil).toBe("1");
          await normal.locator("input,textarea").focus();
          await settled(page);
          const focused = await appearance(normal);
          expect(focused.look.ring).not.toBe("none");
          if (i === 0) await field.getByText("€").click();
          else await control.focus();
          await page.mouse.move(0, 0);
          await settled(page);
          expect(await control.evaluate((e) => document.activeElement === e)).toBe(true);
          const edited = await appearance(field);
          expect(edited.text).toEqual(rest.text);
          expect(edited.look).toEqual(focused.look);
          expect(edited.pencil).toBe("0");
          // the same letters on the same pixels, read and edited
          expect((await control.screenshot()).equals(words)).toBe(true);
          await control.blur();
          await settled(page);
          expect(await appearance(field)).toEqual(rest);
        }
        const first = fields.first().locator("input");
        await first.fill("");
        await first.blur();
        await settled(page);
        expect((await appearance(fields.first())).look).toEqual((await appearance(fields.nth(6))).look);
      },
      { width },
    );
  }, 20000);

test("a subtle choice is plain text beside its arrow; hover and focus keep its words in place", async () => {
  await withPage(async (page) => {
    const choice = page.getByRole("combobox", { name: "Zustand" });
    const rest = await appearance(choice);
    expect(rest.line).toEqual(["none", "none"]);
    expect(rest.look).toEqual({ border: clear, width: "1px", ring: "none", background: clear });
    await hoverInPlace(choice);
    await settled(page);
    const hovered = await appearance(choice);
    expect(hovered.text).toEqual(rest.text);
    expect(hovered.look).toEqual({ ...rest.look, background: await token(page, "var(--k2-n50)") });
    await page.mouse.move(0, 0);
    await choice.focus();
    await settled(page);
    const focused = await appearance(choice);
    expect(focused.text).toEqual(rest.text);
    expect(focused.look.border).toBe(await token(page, "var(--k2-blue)"));
    expect(focused.look.ring).not.toBe("none");
  });
});

test("on a touch screen the pencil shows without a pointer, and goes while the field is edited", async () => {
  await withPage(
    async (page) => {
      const field = page.locator('[data-k2-part="Input"]').nth(2);
      const rest = await appearance(field);
      expect(rest.look).toEqual({ border: clear, width: "1px", ring: "none", background: clear });
      expect([rest.pencil, rest.apart]).toEqual(["1", true]);
      await field.locator("textarea").focus();
      await settled(page);
      const edited = await appearance(field);
      expect(edited.text).toEqual(rest.text);
      expect(edited.pencil).toBe("0");
      expect(edited.look.ring).not.toBe("none");
    },
    { width: 390, touch: true },
  );
});

test.skipIf(browserName === "webkit")("forced colours show a subtle field by its frame and its focus by an outline", async () => {
  await withPage(async (page) => {
    await page.emulateMedia({ forcedColors: "active" });
    await settled(page);
    const field = page.locator('[data-k2-part="Input"]').nth(1);
    const outline = () => field.evaluate((frame) => getComputedStyle(frame).outlineStyle);
    expect((await appearance(field)).look.border).not.toBe(clear);
    expect(await outline()).toBe("none");
    await field.locator("input").focus();
    await settled(page);
    expect(await outline()).toBe("solid");
  });
});

test("a wrong field is red until it has the focus, whose own edge it then shows, and a field's error marks both parts of a date and time", async () => {
  await withPage(async (page) => {
    const bad = await token(page, "var(--k2-bad)");
    const blue = await token(page, "var(--k2-blue)");
    const frame = (control: Locator) => control.locator("xpath=ancestor-or-self::*[contains(@class,'k2-input')][1]");
    for (const control of [
      page.locator('[data-k2-part="Input"]').nth(5).locator("input"),
      page.locator('[data-k2-part="Input"]').nth(11).locator("input"),
      page.getByRole("combobox", { name: "Lager" }),
      page.getByRole("group", { name: "Abholung" }).getByRole("textbox").first(),
      page.getByRole("group", { name: "Abholung" }).getByRole("textbox").last(),
    ]) {
      expect(await control.getAttribute("aria-invalid")).toBe("true");
      const look = () =>
        frame(control).evaluate((element) => [getComputedStyle(element).borderTopColor, getComputedStyle(element).boxShadow !== "none"]);
      expect(await look()).toEqual([bad, false]);
      await control.focus();
      await settled(page);
      expect(await look()).toEqual([blue, true]);
    }
    const parts = page.getByRole("group", { name: "Rückgabe" }).getByRole("textbox");
    expect(await parts.evaluateAll((inputs) => inputs.map((input) => input.getAttribute("aria-invalid")))).toEqual([null, null]);
    const ids = await page.locator(".k2-dtinput input").evaluateAll((inputs) => inputs.map((input) => input.id));
    expect(new Set(ids).size).toBe(4);
  });
});

test("a subtle input fits a dense cell only as its direct child, including in an application's own table", async () => {
  await withPage(
    async (page) => {
      const field = page.locator('[data-k2-part="Input"]').first();
      const before = await appearance(field);
      await field.evaluate((input) => document.querySelector("td")?.append(input));
      const cell = page.locator('td > [data-k2-part="Input"]');
      await hoverInPlace(cell);
      await settled(page);
      const hovered = await appearance(cell);
      expect(hovered.look.background).toBe(await token(page, "var(--k2-blue-tint)"));
      expect(hovered.pencil).toBeUndefined();
      await cell.locator("input").focus();
      await settled(page);
      expect(await cell.evaluate((input) => getComputedStyle(input).borderRadius)).toBe("0px");
      expect((await appearance(cell)).look.ring).toContain("inset");
      const dense = await cell.evaluate((input) => Number.parseFloat(getComputedStyle(input).getPropertyValue("--k2-h-dense")));
      expect((await cell.boundingBox())?.height).toBe(dense - 1);
      await cell.evaluate((input) => {
        const wrapper = document.createElement("div");
        input.replaceWith(wrapper);
        wrapper.append(input);
      });
      expect((await page.locator("td .k2-input").boundingBox())?.height).toBe(before.text.frame[3]);
    },
    { body: "<table><tbody><tr><td></td></tr></tbody></table>" },
  );
});

test("a subtle value too long for its line ends with an ellipsis until the field has the focus", async () => {
  await withPage(async (page) => {
    const field = page.locator('[data-k2-part="Input"]').nth(3);
    const control = field.locator("input");
    await field.evaluate((frame: HTMLElement) => {
      frame.style.width = "120px";
    });
    await control.fill("Montage und Einweisung am Förderband");
    const end = () =>
      control.evaluate((input: HTMLInputElement) => [input.scrollWidth > input.clientWidth, getComputedStyle(input).textOverflow]);
    await settled(page);
    expect(await end()).toEqual([true, "clip"]);
    await control.blur();
    await settled(page);
    expect(await end()).toEqual([true, "ellipsis"]);
  });
});

test("a subtle choice in a dense cell takes the row's height, one line and the cell's square focus, before and after opening", async () => {
  await withPage(
    async (page) => {
      const choice = page.getByRole("combobox", { name: "Zustand" });
      const free = await choice.boundingBox();
      await choice.evaluate((trigger) => document.querySelector("td")?.append(trigger));
      const dense = await choice.evaluate((trigger) => Number.parseFloat(getComputedStyle(trigger).getPropertyValue("--k2-h-dense")));
      expect(free?.height).toBeGreaterThan(dense);
      expect((await choice.boundingBox())?.height).toBe(dense - 1);
      await choice.evaluate((trigger) => {
        const words = trigger.querySelector(".k2-input-value");
        if (words) words.textContent = "Gebraucht mit sehr vielen Worten zum Zustand der Ware";
      });
      expect((await choice.boundingBox())?.height).toBe(dense - 1);
      await choice.focus();
      await settled(page);
      expect(await choice.evaluate((trigger) => getComputedStyle(trigger).borderRadius)).toBe("0px");
      expect((await appearance(choice)).look.ring).toContain("inset");
    },
    { body: '<table style="width:160px"><tbody><tr><td></td></tr></tbody></table>' },
  );
});

test("an inline record value commits once editing ends and its choice stays subtle after opening", async () => {
  await withPage(async (page) => {
    const input = page.locator("#subtle");
    await input.fill("29,30");
    expect(await page.title()).toBe("");
    await input.press("Tab");
    expect(await page.title()).toBe("29,30");
    const trigger = page.getByRole("combobox", { name: "Zustand" });
    expect(await trigger.getAttribute("data-variant")).toBe("subtle");
    const border = () => trigger.evaluate((el) => getComputedStyle(el).borderTopColor);
    await trigger.click();
    await settled(page);
    expect(await border()).not.toBe(clear);
    await page.getByRole("option", { name: "Gebraucht" }).click();
    await page.mouse.move(0, 0);
    await trigger.blur();
    await settled(page);
    expect(await trigger.getAttribute("data-variant")).toBe("subtle");
    expect(await border()).toBe(clear);
  });
});
