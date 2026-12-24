import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { appHostCss } from "../../../../../../../packages/ui/test/app-host-fixture";
import { browserName, launchBrowser, settled } from "../../../../../../../packages/ui/test/browser";
import type {} from "./ImageConverter.browser-harness";
import { buildHarness } from "./image-intake/browser-harness";

const harness = await buildHarness(new URL("./ImageConverter.browser-harness.tsx", import.meta.url));
const fixture = Buffer.from(await Bun.file(new URL("./image-intake/fixtures/sample-48x32.heic", import.meta.url)).arrayBuffer());
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQaPgPAAIzAZDtHsO2AAAAAElFTkSuQmCC", "base64");
let css = "";
let browser: Awaited<ReturnType<typeof launchBrowser>>;
beforeAll(async () => {
  css = await appHostCss(resolve(import.meta.dir, "../../styles/app.css"));
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const open = async (lang: "en" | "de", width: number, search = "") => {
  const tab = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await tab.route("http://image-converter.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (path === "/app.css") return route.fulfill({ contentType: "text/css", body: css });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${lang}" class="light"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body class="k2b-ui" style="margin:0;height:100vh"><div id="root" class="k2-ui" data-k2-host-navigation style="height:100vh;display:flex"></div><script src="/harness.js"></script></body></html>`,
      });
    return route.fulfill({ status: 404 });
  });
  await tab.goto(`http://image-converter.test/${search}`);
  await tab.locator('[data-k2-part="Workspace"]').waitFor();
  return tab;
};

test("mixed image intake keeps every outcome in drop order without moving the first row", async () => {
  const tab = await open("en", 1280);
  try {
    const chooser = tab.waitForEvent("filechooser");
    await tab.getByRole("button", { name: "Add images" }).first().click();
    await (await chooser).setFiles([
      { name: "first.heic", mimeType: "image/heic", buffer: fixture },
      { name: "second.png", mimeType: "image/png", buffer: png },
      { name: "broken.heic", mimeType: "image/heic", buffer: fixture.subarray(0, 64) },
    ]);
    const rows = tab.locator('[data-k2-part="VirtualList"] [data-k2-part="Row"]');
    await tab.waitForFunction(() => document.querySelectorAll('[data-k2-part="VirtualList"] [data-k2-part="Row"]').length >= 2);
    // read in one step on the page: WebKit decodes HEIC itself and may redraw the row while a locator measures it
    const firstRow = () =>
      tab.evaluate(() => {
        const box = document.querySelector('[data-k2-part="VirtualList"] [data-k2-part="Row"]')?.getBoundingClientRect();
        return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
      });
    const before = await firstRow();
    expect(before?.height ?? 0).toBeGreaterThan(0);
    // Safari can finish the native path before this point. Order and geometry still hold.
    await tab.evaluate(() => window.releaseDecodes());
    await tab.locator('[data-k2-part="Row"]').filter({ hasText: "broken.heic" }).filter({ hasText: "could not be read" }).waitFor();
    await tab.waitForFunction(() => document.querySelectorAll('[data-k2-part="VirtualList"] [data-k2-part="Row"]').length === 3);
    const texts = await rows.allTextContents();
    expect(texts[0]).toContain("first.heic");
    expect(texts[1]).toContain("second.png");
    if (browserName === "chromium")
      await tab.waitForFunction(() => document.querySelector('[data-k2-part="Row"]')?.textContent?.includes("HEIC"));
    const failure = tab.locator('[data-k2-part="Row"]').filter({ hasText: "broken.heic" });
    expect(await failure.textContent()).toContain("This image could not be read.");
    expect(await failure.textContent()).toContain("Export it again from the source app");
    expect(await failure.getByRole("button", { name: "Remove" }).count()).toBe(1);
    expect(await firstRow()).toEqual(before);
  } finally {
    await tab.context().close();
  }
}, 30_000);

test("a file that cannot be added keeps its whole reason and recovery hint, from a phone up", async () => {
  for (const lang of ["en", "de"] as const) {
    for (const width of [320, 390, 1280]) {
      const tab = await open(lang, width, "?failures");
      try {
        // each failed file is its own row: the reason whole, the recovery on its line (whole under the pointer), its removal
        const rows = await tab.evaluate(() =>
          Array.from(document.querySelectorAll('[data-k2-part="Row"]')).map((row) => ({
            sideways: row.scrollWidth - row.clientWidth,
            words: (row.textContent ?? "").length > 40,
            remove: Array.from(row.querySelectorAll("button")).some((button) =>
              ["Remove", "Entfernen"].includes(button.textContent?.trim() ?? ""),
            ),
          })),
        );
        expect(rows).toHaveLength(4);
        for (const row of rows) expect({ lang, width, ...row }).toEqual({ lang, width, sideways: 0, words: true, remove: true });
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      } finally {
        await tab.context().close();
      }
    }
  }
}, 60_000);

test("a setting that is not valid says what is wrong at its field and holds the export", async () => {
  const tab = await open("en", 1280);
  try {
    const chooser = tab.waitForEvent("filechooser");
    await tab.getByRole("button", { name: "Add images" }).first().click();
    await (await chooser).setFiles([{ name: "logo.png", mimeType: "image/png", buffer: png }]);
    await tab.evaluate(() => window.releaseDecodes());
    // the quality is a slider from 10 to 100 %: it cannot hold a number outside, so it needs no error of its own
    const quality = tab.getByRole("slider", { name: /Quality/ });
    await quality.waitFor();
    expect(await quality.evaluate((element) => element.getAttribute("aria-valuemin") ?? element.getAttribute("min"))).toBe("10");
    const exportButton = tab.getByRole("button", { name: "Export 1 image" }).last();
    const width = tab.getByRole("spinbutton", { name: /Width at most/ });
    await width.fill("0");
    await tab.getByText("Enter a whole number from 1, or leave it empty.").waitFor();
    expect(await exportButton.isDisabled()).toBe(true);
    await width.fill("");
    expect(await exportButton.isDisabled()).toBe(false);
  } finally {
    await tab.context().close();
  }
}, 30_000);

for (const width of [1280, 390]) {
  test(`${width}: a batch of 1,000 images keeps a window of rows and remembers each edit beyond the window`, async () => {
    const tab = await open("en", width, "?many");
    try {
      tab.setDefaultTimeout(7500);
      const list = tab.getByRole("list", { name: "Images to convert" });
      const first = list.getByText("IMG_0001.png", { exact: true });
      const last = list.getByText("IMG_1000.png", { exact: true });
      const mounted = () => list.evaluate((element) => element.querySelectorAll('[data-k2-part="Row"]').length);
      const scrollToRow = async (end: boolean) => {
        // VirtualList retains the focused row. Move to the batch control before testing removal from the DOM.
        await tab.getByRole("checkbox", { name: "Select all", exact: true }).focus();
        await settled(tab);
        await list.evaluate((element, atEnd) => {
          let pane = element.parentElement;
          while (pane && !/(auto|scroll)/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
          if (!pane) throw new Error("Missing image batch scroll container");
          pane.scrollTop = atEnd
            ? Math.max(0, element.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + pane.scrollTop)
            : 0;
        }, end);
        await (end ? last : first).waitFor();
        await (end ? first : last).waitFor({ state: "detached" });
        expect(await mounted()).toBeLessThan(50);
      };
      await first.waitFor();
      expect(await mounted()).toBeLessThan(50);
      await list.getByRole("button", { name: "Actions for IMG_0001.png" }).click();
      await tab.getByRole("menuitem", { name: "Rotate IMG_0001.png clockwise" }).click();
      await list.getByText(/90°/).waitFor();
      await scrollToRow(true);
      await list.getByRole("button", { name: "Actions for IMG_1000.png" }).click();
      await tab.getByRole("menuitem", { name: "Select IMG_1000.png" }).click();
      await tab.getByRole("button", { name: "Export 1 selected" }).first().waitFor();
      await scrollToRow(false);
      await list.getByText(/90°/).waitFor();
      await scrollToRow(true);
      const selected = list.getByRole("listitem").filter({ hasText: "IMG_1000.png" }).getByRole("checkbox");
      expect(await selected.isChecked()).toBe(true);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await tab.context().close();
    }
  }, 45000);
}
