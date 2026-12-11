import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-navfold.client";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const temp = mkdtempSync(resolve(tmpdir(), "k2-navfold-active-"));
let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const file = resolve(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-navfold.server.tsx", "ssr"));
  const { render }: { render: () => typeof server } = await import(file);
  server = render();
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-navfold.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const fold = (page: Page, name: string) => page.getByRole("button", { name, exact: true, includeHidden: true });
const geometry = (page: Page) =>
  page.locator(".k2-nav .k2-ni").evaluateAll((entries) =>
    entries.map((entry) => {
      const rect = entry.getBoundingClientRect();
      return { name: entry.textContent, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  );
const withPage = async (run: (page: Page) => Promise<void>, hydrate = true) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = pageErrors(page);
  page.setDefaultTimeout(2000);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex;padding:8px}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    if (hydrate) {
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__navFoldHydrated === true);
      await settled(page);
    }
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("NavFold: every ancestor of the current page is open in server markup and hydration keeps its geometry", async () => {
  await withPage(async (page) => {
    expect(await fold(page, "Mehr").getAttribute("aria-expanded")).toBe("true");
    expect(await fold(page, "Rechnungen").getAttribute("aria-expanded")).toBe("true");
    expect(await page.getByRole("link", { name: /^Offen/ }).getAttribute("aria-current")).toBe("page");
    expect(await fold(page, "Archiv").getAttribute("aria-expanded")).toBe("false");
    expect(await fold(page, "Belege").getAttribute("aria-expanded")).toBe("true");
    const sent = await geometry(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__navFoldHydrated === true);
    await settled(page);
    expect(await geometry(page)).toEqual(sent);
    expect(await fold(page, "Mehr").getAttribute("aria-expanded")).toBe("true");
    expect(await fold(page, "Belege").getAttribute("aria-expanded")).toBe("true");
  }, false);
});

test("NavFold: manual closure survives model refreshes, another active entry reopens it, unrelated folds keep their state", async () => {
  await withPage(async (page) => {
    const more = fold(page, "Mehr");
    const bills = fold(page, "Rechnungen");
    const archive = fold(page, "Archiv");
    await archive.click();
    await bills.click();
    await more.click();
    await page.getByRole("button", { name: "Anzahl aktualisieren" }).click();
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    expect(await bills.getAttribute("aria-expanded")).toBe("false");
    expect(await archive.getAttribute("aria-expanded")).toBe("true");
    await page.getByRole("button", { name: "Bezahlte öffnen" }).click();
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    expect(await bills.getAttribute("aria-expanded")).toBe("true");
    expect(await page.getByRole("link", { name: "Bezahlt", exact: true }).getAttribute("aria-current")).toBe("page");
    await more.click();
    await page.getByRole("button", { name: "Andere Seite öffnen" }).click();
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    expect(await archive.getAttribute("aria-expanded")).toBe("true");
    await page.getByRole("button", { name: "Offene öffnen" }).click();
    expect(await more.getAttribute("aria-expanded")).toBe("true");
  });
});

test("NavFold: a fold with open starts open and stays closed after a manual close through model refreshes", async () => {
  await withPage(async (page) => {
    const receipts = fold(page, "Belege");
    expect(await receipts.getAttribute("aria-expanded")).toBe("true");
    await receipts.click();
    await page.getByRole("button", { name: "Anzahl aktualisieren" }).click();
    expect(await receipts.getAttribute("aria-expanded")).toBe("false");
    await receipts.click();
    expect(await receipts.getAttribute("aria-expanded")).toBe("true");
  });
});
