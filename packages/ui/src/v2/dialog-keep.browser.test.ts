import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-keep.client";

// A dialog a person works in keeps its top (test/v2-dialog-keep.client.tsx): from the first press or key in it, content
// that grows (a part a choice shows) does not centre it again, so what stands above stays and the dialog grows down.
// Content that comes before (it loads) still centres it. A failure said in the foot moves nothing. A busy dialog stays
// open whatever asks it to close, until its action answers.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-keep.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The dialog's top and height, and the top and left of its name field and its buttons, in whole pixels. */
const places = (page: Page) =>
  page.evaluate(() => {
    const at = (element: Element | null) => {
      const box = element?.getBoundingClientRect();
      return box ? `${Math.round(box.left)} ${Math.round(box.top)}` : "";
    };
    const dialog = document.querySelector(".k2-dialog")!;
    const buttons = [...dialog.querySelectorAll('[data-slot="foot"] .k2-btn')];
    return {
      top: Math.round(dialog.getBoundingClientRect().top),
      height: Math.round(dialog.getBoundingClientRect().height),
      name: at(dialog.querySelector("input")),
      buttons: buttons.map(at),
    };
  });

test("content that loads before anyone works in the dialog centres it again", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__k2Load?.());
    await settled(page);
    const { top, height } = await places(page);
    expect(Math.abs(top - (900 - height) / 2)).toBeLessThanOrEqual(1);
  });
});

test("a part a press shows keeps the dialog's top and the name where it stood; the dialog grows down", async () => {
  await withPage(async (page) => {
    const before = await places(page);
    await page.getByRole("button", { name: "Mehr zeigen" }).click();
    await page.getByText("Brutto ist Netto plus USt.").waitFor();
    await settled(page);
    const after = await places(page);
    expect(after.height).toBeGreaterThan(before.height);
    expect(after.top).toBe(before.top);
    expect(after.name).toBe(before.name);
  });
});

test("a busy dialog stays open on Escape, its close button and a press outside; a failure in its foot moves nothing", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    const before = await places(page);
    await dialog.getByRole("button", { name: "Speichern" }).click();
    expect(await dialog.getAttribute("aria-busy")).toBe("true");
    expect(await dialog.getByRole("button", { name: "Abbrechen" }).isDisabled()).toBe(true);
    expect(await dialog.getByRole("button", { name: /^(Schließen|Close)$/ }).isDisabled()).toBe(true);
    await page.keyboard.press("Escape");
    await page.mouse.click(8, 8);
    await settled(page);
    expect(await page.evaluate(() => window.__k2Closes)).toBe(0);
    await dialog.waitFor({ state: "visible" });
    // the action fails: its words stand in the foot beside the buttons, and nothing of the dialog moves
    await page.evaluate(() => window.__k2Finish?.(false));
    await dialog.getByRole("status").getByText("Die Base ließ sich nicht anlegen.").waitFor();
    await settled(page);
    expect(await places(page)).toEqual(before);
    // no longer busy: Escape closes it
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Closes)).toBe(1);
  });
});

test("a busy dialog that succeeds closes by its action's answer", async () => {
  await withPage(async (page) => {
    const dialog = page.getByRole("dialog", { name: "Neue Base" });
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Closes)).toBe(0);
    await page.evaluate(() => window.__k2Finish?.(true));
    await dialog.waitFor({ state: "hidden" });
  });
});
