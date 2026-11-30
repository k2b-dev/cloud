import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import { installSsrTransform, type PageSwapApp, startPageSwapApp } from "../../../../scripts/fixtures/page-swap-app";

// A settings form keeps its draft only in the page. A link to another page of the same app swaps the page (pageSwap),
// which never fires beforeunload: the draft must ask first, and Cancel keeps it (#4765).
setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "src");
installSsrTransform(appRoot);
const { draftRoutes } = await import("./src/pages");
let app: PageSwapApp;

beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [appRoot],
    app: {
      id: "draft",
      name: "Draft",
      icon: "ti ti-forms",
      description: "A settings form",
      routes: ["/app/draft"],
      nav: { href: "/app/draft", section: "primary" },
    },
    routes: draftRoutes,
    failurePath: "/app/draft/failure",
  });
}, 180_000);
afterAll(async () => {
  await app?.close();
});

test("an unsaved settings draft asks before a link swaps the page away; Cancel keeps it, Leave goes", async () => {
  const page = await app.browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${app.origin}/app/draft`);
    const field = page.getByLabel("Club name");
    await field.waitFor();
    await page.waitForLoadState("networkidle");
    // The page swaps: a link inside the app replaces the column without a document load.
    expect(await page.evaluate(() => Boolean(document.querySelector(".cloud-app-canvas[data-nav-scope]")))).toBe(true);
    await field.fill("Musterverein Nord");
    // A document load would drop this mark; a swap keeps the window.
    await page.evaluate(() => Object.assign(window, { draftSwapMark: true }));

    await page.getByRole("link", { name: "Other page" }).click();
    const question = page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({ hasText: "Leave without saving?" });
    await question.waitFor({ timeout: 5_000 });
    expect(await question.innerText()).toContain("1 change will be lost.");
    await question.getByRole("button", { name: "Cancel" }).click();
    await question.waitFor({ state: "detached" });
    expect(new URL(page.url()).pathname).toBe("/app/draft");
    expect(await field.inputValue()).toBe("Musterverein Nord");

    // Leaving on purpose goes where the click wanted, as a swap.
    await page.getByRole("link", { name: "Other page" }).click();
    await question.waitFor();
    await question.getByRole("button", { name: "Leave" }).click();
    await page.locator('[data-draft-page="other"]').waitFor();
    expect(new URL(page.url()).pathname).toBe("/app/draft/other");
    expect(await page.evaluate(() => (window as { draftSwapMark?: boolean }).draftSwapMark)).toBe(true);
  } finally {
    await page.close();
  }
});
