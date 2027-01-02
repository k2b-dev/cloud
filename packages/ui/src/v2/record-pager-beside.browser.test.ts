import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-record-pager-beside.client";
import { measureV2Layout } from "./testing";

// A record beside its list (RecordHead pager with `beside`, test/v2-record-pager-beside.client.tsx): ↑ and ↓ page, also
// with the focus in the list, and the list's own walk never acts on the same press. Fields, menus, dialogs and the text
// of the record keep their keys. ← and → do nothing here.

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-record-pager-beside.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, { width = 1440, listKeys = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((keys) => (window.__k2ListKeys = keys), listKeys);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const pages = (page: Page) => page.evaluate(() => window.__k2Pages!.splice(0));
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
  return pages(page);
};
/** The words of what has the focus; the page itself has none. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement;
    if (!at || at === document.body) return null;
    return (at.closest("[data-virtual-index], [data-value]") ?? at).textContent?.trim() || at.getAttribute("aria-label");
  });
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

test("two arrows up and down without a count, disabled at the first and the last record", async () => {
  for (const width of [1440, 390])
    await withPage(
      async (page) => {
        const steps = () =>
          page.locator(".k2-pager .k2-btn").evaluateAll((all) =>
            all.map((step) => ({
              label: step.getAttribute("aria-label"),
              icon: step.querySelector(".ti")?.className.match(/ti-[a-z-]+/)?.[0],
              disabled: step.matches(":disabled, [aria-disabled='true']"),
            })),
          );
        expect(await steps()).toEqual([
          { label: "Vorheriger (↑)", icon: "ti-chevron-up", disabled: false },
          { label: "Nächster (↓)", icon: "ti-chevron-down", disabled: false },
        ]);
        expect(await page.locator(".k2-pager-at").count()).toBe(0);
        expect((await measureV2Layout(page)).problems).toEqual([]);
        await page.getByRole("link", { name: "Vorheriger (↑)" }).click();
        await page.getByRole("link", { name: "Vorheriger (↑)" }).click();
        expect(await pages(page)).toEqual(["#r-2", "#r-1"]);
        expect((await steps()).map(({ disabled }) => disabled)).toEqual([true, false]);
      },
      { width },
    );
}, 20_000);

test("↑ and ↓ page from the page itself, from the pager and from a row, one record for each press", async () => {
  await withPage(async (page) => {
    await blur(page);
    expect(await press(page, "ArrowDown")).toEqual(["#r-4"]);
    expect(await press(page, "ArrowUp")).toEqual(["#r-3"]);
    expect(await press(page, "ArrowLeft", "ArrowRight", "Alt+ArrowDown", "Shift+ArrowUp")).toEqual([]);

    await page.getByRole("link", { name: "Nächster (↓)" }).focus();
    expect(await press(page, "ArrowDown")).toEqual(["#r-4"]);

    // The focus stays where it is: the list's own walk leaves out a press that the pager takes.
    const row = page.getByRole("link", { name: "Einlieferung 2", exact: true });
    await row.focus();
    const before = await focused(page);
    expect(await press(page, "ArrowDown")).toEqual(["#r-5"]);
    expect(await focused(page)).toBe(before);

    // Held: the first press pages, and the repeats neither page nor walk.
    await page.keyboard.down("ArrowDown");
    await page.keyboard.down("ArrowDown");
    await page.keyboard.down("ArrowDown");
    await page.keyboard.up("ArrowDown");
    expect(await pages(page)).toEqual(["#r-6"]);
    expect(await focused(page)).toBe(before);

    // Home still walks the list, which shows that its own keys are at work.
    await page.keyboard.press("Home");
    expect(await focused(page)).not.toBe(before);
    expect(await pages(page)).toEqual([]);
  });
}, 20_000);

test("at the first record ↑ in the list does nothing at all", async () => {
  await withPage(async (page) => {
    await page.getByRole("link", { name: "Einlieferung 1", exact: true }).click();
    await page.getByRole("link", { name: "Einlieferung 2", exact: true }).focus();
    const before = await focused(page);
    expect(await pages(page)).toEqual(["#r-1"]);
    expect(await press(page, "ArrowUp")).toEqual([]);
    expect(await focused(page)).toBe(before);
  });
}, 20_000);

test("a list whose rows walk with the same keys pages and does not walk", async () => {
  await withPage(
    async (page) => {
      await page.locator("#records [data-value='2']").focus();
      const before = await focused(page);
      expect(await press(page, "ArrowDown")).toEqual(["#r-4"]);
      expect(await press(page, "ArrowUp")).toEqual(["#r-3"]);
      expect(await focused(page)).toBe(before);
      await page.keyboard.press("End");
      expect(await focused(page)).not.toBe(before);
    },
    { listKeys: true },
  );
}, 20_000);

test("a field, a menu, a dialog and the text of the record keep their keys", async () => {
  await withPage(async (page) => {
    for (const field of ["Suchen", "Notiz"]) {
      await page.getByRole("textbox", { name: field }).focus();
      expect(await press(page, "ArrowDown", "ArrowUp")).toEqual([]);
    }
    await page.getByRole("button", { name: "Mehr zu 2", exact: true }).click();
    await page.getByRole("menu").waitFor({ state: "visible" });
    expect(await press(page, "ArrowDown", "ArrowUp")).toEqual([]);
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Stornieren" }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    expect(await press(page, "ArrowDown", "ArrowUp")).toEqual([]);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });

    // After a press in the text the arrows scroll it. A press in the list gives them back.
    await blur(page);
    await page.getByText("Artikel 4 ist aufgenommen.").click();
    expect(await press(page, "ArrowDown", "ArrowUp")).toEqual([]);
    await page.getByRole("link", { name: "Einlieferung 5", exact: true }).click();
    expect(await press(page, "ArrowDown")).toEqual(["#r-5", "#r-6"]);
  });
}, 20_000);

test("with two records beside their lists, the page itself belongs to neither", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__k2Second!());
    await settled(page);
    expect(await page.locator(".k2-pager[data-keys='beside']").count()).toBe(2);
    await blur(page);
    expect(await press(page, "ArrowDown")).toEqual([]);
    await page.getByRole("link", { name: "Einlieferung 2", exact: true }).focus();
    expect(await press(page, "ArrowDown")).toEqual(["#r-4"]);
  });
}, 20_000);
