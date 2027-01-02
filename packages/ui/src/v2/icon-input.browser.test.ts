import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, offLook, pageErrors, settled } from "../../test/browser";
import { iconFontFile, iconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-icon-input.client";

const css = shippedV2Sheet(resolve(import.meta.dir, "../.."));
let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-icon-input.server").render;

beforeAll(async () => {
  const ssr = await bundleV2Entry("v2-icon-input.server.tsx", "ssr");
  ({ render } = await import(`data:text/javascript;base64,${Buffer.from(ssr).toString("base64")}`));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-icon-input.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const trigger = (page: Page, name = "Notebook") => page.getByRole("button", { name });
const sent = (page: Page) => page.locator("form").evaluate((form: HTMLFormElement) => Object.fromEntries(new FormData(form)));
const focused = (target: Locator) => target.evaluate((element) => document.activeElement === element);
/** The suggestions, or an application's own list; what else the font has follows below them. */
const labels = (page: Page) => page.getByRole("rowgroup").first().getByRole("gridcell").allTextContents();

const fixture = async (width: number, locale: string, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce", hasTouch: phone });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const { html, script } = render(locale);
    await page.route("http://icon.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
      if (path !== "/") return route.fulfill({ path: iconFontFile(path) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}
          <link rel="stylesheet" href="/tabler-icons.css"><style>${css}
          body { margin: 0; background: var(--k2-surface); } form { container: k2-pane / inline-size; max-width: 700px; margin-left: auto; padding: 16px; }
          </style></head><body class="k2-ui" data-theme="${phone ? "dark" : "light"}"><div id="root">${html}</div></body></html>`,
      });
    });
    await page.goto("http://icon.test/");
    await settled(page);
    const before = await trigger(page).boundingBox();
    for (const live of [false, true]) {
      if (live) {
        await page.addScriptTag({ content: bundle });
        await page.waitForFunction(() => window.__k2Mounted);
        await settled(page);
      }
      expect(await trigger(page).boundingBox()).toEqual(before);
      const book = locale.startsWith("de") ? "Buch" : "Book";
      expect(await page.getByRole("button", { name: `Notebook ${book}`, exact: true }).textContent()).toBe(book);
      expect(await trigger(page).locator(".ti-book").count()).toBe(1);
      expect(await trigger(page, "Locked").isDisabled()).toBe(true);
      expect(await trigger(page, "Base").getAttribute("aria-invalid")).toBe("true");
      expect(await sent(page)).toEqual({ notebook: "ti ti-book", base: "database", link: "ti ti-link" });
      expect(await page.getByRole("grid").count()).toBe(0);
    }
    await run(page);
    expect(await page.locator("form").getAttribute("data-submitted")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test(
  "a Setting finds German words, compounds and English keywords across the catalogue unless a group was chosen",
  () =>
    fixture(1440, "de-AT", async (page) => {
      const notebook = trigger(page);
      await page.locator("form").evaluate((form: HTMLFormElement) => {
        form.addEventListener("change", (event) => {
          if (event.target instanceof HTMLInputElement && event.target.name === "notebook") form.dataset.icon = event.target.value;
        });
      });
      await page.getByText("Notebook", { exact: true }).click();
      expect(await focused(notebook)).toBe(true);
      await page.keyboard.press("ArrowDown");
      const panel = page.getByRole("dialog", { name: "Symbol auswählen..." });
      const search = page.getByRole("searchbox", { name: "Suchen" });
      await search.waitFor();
      await settled(page);
      expect(await focused(search)).toBe(true);
      expect(await search.getAttribute("name")).toBeNull();
      expect(await page.getByRole("radio", { checked: true }).textContent()).toBe("Empfohlen");
      expect(await offLook(page.getByRole("radio"))).toEqual([]);
      expect(await page.getByRole("gridcell", { selected: true }).textContent()).toBe("Buch");
      const before = await panel.boundingBox();
      expect(before!.width).toBeGreaterThan((await notebook.boundingBox())!.width);
      expect(before!.x + before!.width).toBeLessThanOrEqual(1440 - 8);
      await search.fill("gro");
      expect(await labels(page)).toEqual(["Aufwärtstrend", "Freunde", "Keimling", "Personen"]);
      expect(await page.getByRole("radio", { checked: true }).textContent()).toBe("Alle");
      await search.fill("karte");
      expect(await labels(page)).toEqual(["Karte", "Kreditkarte", "Eintrittskarte"]);
      await search.fill("truck");
      expect(await labels(page)).toEqual(["Lastwagen", "Lieferung"]);
      await search.fill("start");
      await page.getByRole("radio", { name: "Medien" }).click();
      expect(await labels(page)).toEqual(["Abspielen"]);
      await search.fill("truck");
      await page.getByText("Keine Ergebnisse", { exact: true }).waitFor();
      expect(await page.getByRole("gridcell").count()).toBe(0);
      await search.press("Enter");
      await settled(page);
      expect(await panel.boundingBox()).toEqual(before);
      expect(await sent(page)).toEqual({ notebook: "ti ti-book", base: "database", link: "ti ti-link" });
      await page.getByRole("radio", { name: "Alle" }).click();
      await search.press("Enter");
      await panel.waitFor({ state: "hidden" });
      expect(await focused(notebook)).toBe(true);
      expect(await notebook.textContent()).toBe("Lastwagen");
      expect(await page.locator("form").getAttribute("data-icon")).toBe("ti ti-truck");
      expect((await sent(page)).notebook).toBe("ti ti-truck");
      await page.locator("form").evaluate((form: HTMLFormElement) => form.reset());
      expect(await notebook.textContent()).toBe("Lastwagen");
      expect((await sent(page)).notebook).toBe("ti ti-truck");
      await notebook.click();
      expect(await search.inputValue()).toBe("");
      await page.getByRole("button", { name: "Auswahl löschen" }).click();
      expect(await notebook.textContent()).toBe("Choose a symbol");
      expect(await page.locator("#change").textContent()).toBe("null");
      expect(await page.locator("form").getAttribute("data-icon")).toBe("");
      expect((await sent(page)).notebook).toBe("");
      expect(await page.locator("form").evaluate((form: HTMLFormElement) => form.reportValidity())).toBe(false);
      expect(await focused(notebook)).toBe(true);
    }),
  20_000,
);

test(
  "one Tab stop per group and grid, arrows follow the rows, scrolling and Escape stay in the picker",
  () =>
    fixture(1440, "en", async (page) => {
      const link = trigger(page, "Rail link");
      await link.press("Enter");
      const search = page.getByRole("searchbox");
      await search.waitFor();
      await page.keyboard.press("Tab");
      expect(await focused(trigger(page, "Close"))).toBe(true);
      await page.keyboard.press("Tab");
      const checked = page.getByRole("radio", { checked: true });
      expect(await focused(checked)).toBe(true);
      await page.keyboard.press("End");
      expect(await checked.textContent()).toBe("Devices");
      await page.keyboard.press("ArrowLeft");
      expect(await checked.textContent()).toBe("Media");
      await page.keyboard.press("Home");
      expect(await checked.textContent()).toBe("All");
      await page.keyboard.press("Tab");
      const cells = page.getByRole("gridcell");
      expect(await focused(page.getByRole("gridcell", { selected: true }))).toBe(true);
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowRight");
      expect(await focused(cells.nth(6))).toBe(true);
      await page.keyboard.press("Control+End");
      expect(await focused(cells.last())).toBe(true);
      expect(await page.locator(".k2-icons-grid").evaluate((grid) => grid.scrollTop)).toBeGreaterThan(0);
      await page.keyboard.press("p");
      expect(await focused(search)).toBe(true);
      expect(await search.inputValue()).toBe("p");
      await page.keyboard.press("Escape");
      await search.waitFor({ state: "hidden" });
      expect(await focused(link)).toBe(true);
      expect((await sent(page)).link).toBe("ti ti-link");
      await link.click();
      expect(await page.getByRole("button", { name: "Clear selection" }).count()).toBe(0);
      await search.fill("pizza");
      await search.press("ArrowDown");
      await page.keyboard.press("Space");
      expect((await sent(page)).link).toBe("ti ti-pizza");
      await page.locator("form").evaluate((form: HTMLFormElement) => form.reset());
      expect(await link.textContent()).toBe("Link");
      expect((await sent(page)).link).toBe("ti ti-link");
    }),
  20_000,
);

test(
  "custom options keep their names and exact stored values and omit the group controls",
  () =>
    fixture(1440, "en", async (page) => {
      const base = trigger(page, "Base");
      await base.click();
      await page.getByRole("searchbox").fill("money");
      expect(await labels(page)).toEqual(["Euro"]);
      expect(await page.getByRole("radiogroup").count()).toBe(0);
      expect(await page.getByRole("button", { name: "Clear selection" }).count()).toBe(0);
      await page.getByRole("gridcell", { name: "Euro" }).click();
      expect(await base.textContent()).toBe("Euro");
      expect(await base.locator(".ti-currency-euro").count()).toBe(1);
      expect((await sent(page)).base).toBe("currency-euro");
    }),
  20_000,
);

for (const width of [320, 390])
  test(
    `${width} px: dark touch sheet with 44 px targets, horizontal groups and a scrolling grid`,
    () =>
      fixture(width, "de", async (page) => {
        const notebook = trigger(page);
        expect((await notebook.boundingBox())!.height).toBe(44);
        await notebook.tap();
        const panel = page.getByRole("dialog");
        await panel.waitFor();
        await settled(page);
        expect(await panel.getAttribute("data-presentation")).toBe("sheet");
        const box = (await panel.boundingBox())!;
        expect(box.width).toBe(width);
        expect(Math.abs(box.y + box.height - 800)).toBeLessThanOrEqual(1);
        expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
        expect(
          await panel.locator("button, .k2-input").evaluateAll((buttons) =>
            buttons.every((button) => {
              const box = button.getBoundingClientRect();
              return box.height >= 44 && box.width >= 44;
            }),
          ),
        ).toBe(true);
        await page.getByRole("radio", { name: "Geräte" }).tap();
        expect(await page.getByRole("radiogroup").evaluate((strip) => strip.scrollLeft)).toBeGreaterThan(0);
        await page.getByRole("radio", { name: "Alle" }).tap();
        const grid = page.locator(".k2-icons-grid");
        const last = page.getByRole("gridcell").last();
        await last.scrollIntoViewIfNeeded();
        expect(await grid.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        await page.getByRole("searchbox").fill("pizza");
        expect(await grid.evaluate((element) => element.scrollTop)).toBe(0);
        await page.getByRole("gridcell", { name: "Pizza", exact: true }).tap();
        await panel.waitFor({ state: "hidden" });
        expect((await sent(page)).notebook).toBe("ti ti-pizza");
        expect(await notebook.textContent()).toBe("Pizza");
      }),
    20_000,
  );

test(
  "a picker inside a chat dialog closes on its own and leaves the draft in place",
  () =>
    fixture(390, "en", async (page) => {
      await trigger(page, "Edit chat").tap();
      const chat = trigger(page, "Chat icon");
      await chat.tap();
      const search = page.getByRole("searchbox");
      await search.fill("truck");
      await page.keyboard.press("Escape");
      await search.waitFor({ state: "hidden" });
      await chat.waitFor({ state: "visible" });
      expect(await page.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Team");
      await chat.tap();
      await search.fill("truck");
      await page.getByRole("gridcell", { name: "Truck", exact: true }).tap();
      await search.waitFor({ state: "hidden" });
      expect(await chat.textContent()).toBe("Truck");
    }),
  20_000,
);
