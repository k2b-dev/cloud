import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-kept.client";

// A status row's filters stay mounted while it shows a selection (hidden and inert, not removed): a toggle keeps its
// state and a field its words when the selection ends. A deed of the selection that had the focus hands it to the
// row's first filter when the selection ends, never to the page (test/v2-status-kept.client.tsx).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-kept.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const select = async (page: Page, on: boolean) => {
  await page.evaluate((value) => window.__kept.select(value), on);
  await settled(page);
};

test("1440: a filter's own state and typed words stay through a selection and back", async () => {
  await withPage(1440, async (page) => {
    await page.locator(".local-toggle").click();
    await page.locator(".local-text").fill("Lager Süd");
    await select(page, true);
    await page.getByText("2 ausgewählt", { exact: true }).waitFor();
    // while chosen the filters are out of sight and out of reach, not gone
    const held = await page.evaluate(() => {
      const toggle = document.querySelector<HTMLElement>(".local-toggle")!;
      return { there: toggle.isConnected, seen: toggle.getClientRects().length > 0, inert: !!toggle.closest("[inert]") };
    });
    expect(held).toEqual({ there: true, seen: false, inert: true });
    await select(page, false);
    expect(await page.locator(".local-toggle").getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".local-text").inputValue()).toBe("Lager Süd");
    await page.locator(".local-toggle").waitFor({ state: "visible" });
  });
});

test("1440: the way out of a selection that had the focus hands it to the row's first filter", async () => {
  await withPage(1440, async (page) => {
    await select(page, true);
    const clear = page.getByRole("button", { name: "Auswahl aufheben" });
    await clear.focus();
    await page.keyboard.press("Enter");
    await page.locator(".local-toggle").waitFor();
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("local-toggle");
  });
});
