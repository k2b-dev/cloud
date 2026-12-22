import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tile-button.client";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; } form, [role=radiogroup] { display: grid; gap: 8px; } .ti { display: inline-block; width: 1em; height: 1em; } .templates { grid-template-columns: repeat(2, 48px); }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tile-button.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dark: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("https://tiles.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
      }),
    );
    await page.goto("https://tiles.test/");
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
const submitted = (page: Page) => page.locator("form").evaluate((form) => Object.fromEntries(new FormData(form as HTMLFormElement)));

test("wrapped tile buttons share the available column and stack without clipping the choices", () =>
  withPage(800, false, async (page) => {
    const group = page.getByRole("radiogroup", { name: "Ort" });
    for (const [width, columns] of [
      [800, 4],
      [520, 2],
      [390, 1],
      [184, 1],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await settled(page);
      const tiles = await group.locator(".k2-tile-button").evaluateAll((buttons) =>
        buttons.map((el) => {
          const box = el.getBoundingClientRect();
          return { width: box.width, top: box.top, overflow: el.scrollWidth - el.clientWidth };
        }),
      );
      expect(tiles).toHaveLength(4);
      expect(new Set(tiles.map((tile) => tile.top)).size).toBe(4 / columns);
      expect(tiles.every((tile) => tile.width === (width - (columns - 1) * 8) / columns && tile.overflow === 0)).toBe(true);
    }
  }));

test("one radio Tab stop, arrow and boundary keys follow the current order, a form reset keeps the controlled values", async () => {
  await withPage(340, false, async (page) => {
    const key = (key: string) => page.keyboard.press(key);
    const action = page.getByRole("button", { name: "Rechnung Für einen Verkauf", exact: true });
    expect(await action.getAttribute("aria-describedby")).toBeNull();
    expect(await action.getAttribute("type")).toBe("button");
    await action.focus();
    await key("Enter");
    expect(await action.getAttribute("aria-pressed")).toBe("true");
    await key("Tab");
    expect(await focused(page)).toBe("Halle");
    expect(await submitted(page)).toEqual({ ort: "Halle" });
    await key("ArrowRight");
    expect(await focused(page)).toBe("Laden");
    expect(await submitted(page)).toEqual({ ort: "Laden" });
    expect(await page.getByRole("radio", { name: "Halle" }).getAttribute("aria-describedby")).toBeNull();
    expect(
      await page
        .getByRole("radio", { name: "Laden" })
        .evaluate((el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent),
    ).toBe("Ausgewählt");
    await page.evaluate(() => window.reorderPlaces());
    await page.getByRole("radio", { name: "Laden" }).focus();
    await key("Home");
    expect(await focused(page)).toBe("Lager");
    await key("End");
    expect(await focused(page)).toBe("Laden");
    await key("Tab");
    expect(await focused(page)).toBe("Kopie");
    await key("Space");
    expect(await submitted(page)).toEqual({ ort: "Laden", copy: "yes" });
    await page.evaluate(() => document.forms[0]!.reset());
    expect(await submitted(page)).toEqual({ ort: "Laden", copy: "yes" });
    // While copying, the caller rejects a change. Native state and form data must agree.
    await page.getByText("Halle", { exact: true }).click();
    expect(await submitted(page)).toEqual({ ort: "Laden", copy: "yes" });
    await page.getByText("Auch eine Kopie für die Ablage anlegen").click();
    await page.getByText("Halle", { exact: true }).click();
    await page.getByText("Nur Vorschau").click();
    expect(await page.getByRole("checkbox", { name: "Nur Vorschau" }).isChecked()).toBe(false);
    expect(await submitted(page)).toEqual({ ort: "Halle" });
  });
});

test("picture choices keep their accessible names, full hit area and native radio keys", () =>
  withPage(320, true, async (page) => {
    const pictures = page.getByRole("radiogroup", { name: "Motiv" });
    const tile = pictures.locator("label").first();
    const sun = pictures.getByRole("radio", { name: "Sonne" });
    const cloud = pictures.getByRole("radio", { name: "Wolke" });
    expect(await pictures.innerText()).not.toContain("Sonne");
    expect(await sun.isChecked()).toBe(false);
    expect(await sun.boundingBox()).toEqual(await tile.boundingBox());
    expect((await sun.boundingBox())!.height).toBe(48);
    await sun.click();
    await sun.focus();
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("Wolke");
    expect(await cloud.isChecked()).toBe(true);
    expect(await submitted(page)).toMatchObject({ motiv: "Wolke" });
    await tile.click({ position: { x: 4, y: 4 } });
    expect(await sun.isChecked()).toBe(true);
  }));

test("navigation uses the link contract, disabled tiles have no action", async () => {
  await withPage(390, false, async (page) => {
    const link = page.getByRole("link", { name: "Belege Alle öffnen", exact: true });
    expect(await link.getAttribute("aria-describedby")).toBeNull();
    expect(await link.getAttribute("href")).toBe("/docs");
    expect(await link.getAttribute("aria-current")).toBe("page");
    const keptNative = await link.evaluate((el) => {
      let native = false;
      document.addEventListener(
        "click",
        (event) => {
          native = !event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      el.dispatchEvent(new MouseEvent("click", { ctrlKey: true, cancelable: true, bubbles: true }));
      return native;
    });
    expect(keptNative).toBe(true);
    expect(await page.locator("output").innerText()).toBe("0");
    await link.click();
    await page.waitForFunction(() => document.querySelector("output")?.textContent === "1");
    expect(await page.locator("output").innerText()).toBe("1");
    expect(page.url()).toBe("https://tiles.test/");
    const closed = page.getByRole("link", { name: "Archiv" });
    expect(await closed.getAttribute("href")).toBeNull();
    expect(await closed.getAttribute("aria-disabled")).toBe("true");
    await closed.dispatchEvent("click");
    expect(await page.locator("output").innerText()).toBe("1");
    expect(await page.getByRole("button", { name: "Neuer Ordner" }).isDisabled()).toBe(true);
    expect(await page.getByRole("radio", { name: "Geschlossen" }).isDisabled()).toBe(true);
  });
});

for (const dark of [false, true])
  test(`one surface fits the cell, with marks, hover and keyboard focus in ${dark ? "dark" : "light"} mode`, async () => {
    await withPage(194, dark, async (page) => {
      const action = page.getByRole("button", { name: "Rechnung" });
      const idle = await action.evaluate((el) => getComputedStyle(el).backgroundColor);
      await action.hover();
      await settled(page);
      if (await page.evaluate(() => matchMedia("(hover: hover)").matches))
        expect(await action.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(idle);
      await page.keyboard.press("Tab");
      await settled(page);
      expect(await action.evaluate((el) => getComputedStyle(el).boxShadow)).toContain("2px");
      await page.keyboard.press("Tab");
      await settled(page);
      const current = page.locator("label:has(input:checked)");
      expect(await current.evaluate((el) => getComputedStyle(el).boxShadow)).toContain("2px");
      expect(await current.locator(".k2-radio").evaluate((el) => getComputedStyle(el).boxShadow)).toContain("3px");
      await page.keyboard.press("Tab");
      await settled(page);
      expect(await current.evaluate((el) => getComputedStyle(el).boxShadow)).toContain("1px");
      const tiles = await page.locator(".k2-tile-button:not([data-label-hidden])").evaluateAll((all) =>
        all.map((el) => {
          const rect = el.getBoundingClientRect();
          const mark = el.querySelector("[data-k2-mark]")?.getBoundingClientRect();
          return {
            width: rect.width,
            overflow: el.scrollWidth - el.clientWidth,
            opacity: getComputedStyle(el).opacity,
            mark: mark && [mark.width, mark.height, rect.right - mark.right, mark.top - rect.top],
          };
        }),
      );
      expect(tiles.length).toBe(10);
      for (const tile of tiles) {
        expect(tile.width).toBe(194);
        expect(tile.overflow).toBe(0);
        if (tile.mark) expect(tile.mark).toEqual([16, 16, 12, 14]);
      }
      expect(tiles.filter((tile) => tile.opacity === "0.5")).toHaveLength(3);
    });
  });
