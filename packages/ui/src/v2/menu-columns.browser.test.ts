import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-menu-columns.demo";

// A menu with its sections in columns (`Menu columns`, look A of cloud/menu-fancy): the sections stand side by side,
// a line runs over the whole menu between rows of sections, Left and Right move across the columns, the phone's sheet
// puts the sections under each other; hovering an entry moves nothing.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-menu-columns"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, { width = 1440, touch = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const open = async (page: Page, name: string) => {
  await page.getByRole("button", { name }).click();
  await page.locator('.k2-menu[data-columns] [role="menuitem"]').first().waitFor();
  await settled(page);
};
const groups = (page: Page) =>
  page.$$eval(".k2-menu > .k2-mgroup", (all) =>
    all.map((group) => {
      const box = group.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), row: group.getAttribute("data-row") };
    }),
  );

test("1440: three sections stand side by side in one row, each named by its tile, the keys quiet at the end", async () => {
  await withPage(async (page) => {
    await open(page, "Mehr zur Bestellung");
    const placed = await groups(page);
    expect(placed.map((group) => group.row)).toEqual(["0", "0", "0"]);
    expect(new Set(placed.map((group) => group.y)).size).toBe(1);
    expect(placed[0]!.x).toBeLessThan(placed[1]!.x);
    expect(placed[1]!.x).toBeLessThan(placed[2]!.x);
    expect(await page.locator(".k2-menu[data-columns] .k2-mh-tile").count()).toBe(3);
    // the lines between sections give way to the columns
    expect(
      await page
        .locator(".k2-menu[data-columns] > .k2-msep")
        .evaluateAll((all) => all.every((line) => getComputedStyle(line).display === "none")),
    ).toBe(true);
    const meta = page.getByRole("menuitem", { name: /Bearbeiten/ }).locator(".k2-mi-meta");
    expect(await meta.textContent()).toBe("E");
    // the sections' headings name their groups
    for (const name of ["Bestellung", "Versand und Geld", "Ansehen"]) expect(await page.getByRole("group", { name }).count()).toBe(1);
  });
});

test("1440: five sections in two rows; the second row's line runs over the whole menu", async () => {
  await withPage(async (page) => {
    await open(page, "Mehr zum Artikel");
    const placed = await groups(page);
    expect(placed.map((group) => group.row)).toEqual(["0", "0", "0", "1", "1"]);
    expect(placed[3]!.y).toBeGreaterThan(placed[0]!.y);
    expect(placed[3]!.x).toBe(placed[0]!.x);
    const line = await page.locator(".k2-menu[data-columns] > .k2-mgroup[data-row-start]").evaluate((group) => {
      const menu = group.parentElement!.getBoundingClientRect();
      const box = group.getBoundingClientRect();
      const style = getComputedStyle(group, "::before");
      const left = box.left + Number.parseFloat(style.left);
      return {
        left: Math.round(left),
        right: Math.round(left + Number.parseFloat(style.width)),
        menu: [Math.round(menu.left + 1), Math.round(menu.right - 1)],
      };
    });
    expect([line.left, line.right]).toEqual(line.menu);
  });
});

test("Left and Right move across the columns to the entry at the same place; Up and Down walk the order", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Mehr zum Artikel" }).focus();
    await page.keyboard.press("Enter");
    const focused = () => page.evaluate(() => document.activeElement?.querySelector(".k2-mi-label")?.textContent ?? "");
    await page.waitForFunction(() => document.activeElement?.closest(".k2-menu") !== null);
    expect(await focused()).toBe("Bearbeiten");
    await page.keyboard.press("ArrowDown");
    expect(await focused()).toBe("Duplizieren");
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("Inventur");
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("Rabatt");
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("Im Laden zeigen");
    await page.keyboard.press("ArrowLeft");
    expect(await focused()).toBe("Rabatt");
    await page.keyboard.press("Enter");
    await page.locator(".k2-menu").waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__menuDeeds)).toEqual(["Rabatt"]);
  });
});

test("hovering an entry changes its fill only: nothing in the menu moves", async () => {
  await withPage(async (page) => {
    await open(page, "Mehr zum Artikel");
    const boxes = () =>
      page.$$eval(".k2-menu [role='menuitem'], .k2-menu", (all) => all.map((element) => element.getBoundingClientRect().toJSON()));
    const before = await boxes();
    await page.getByRole("menuitem", { name: "Umlagern" }).hover();
    await settled(page);
    expect(await boxes()).toEqual(before);
  });
});

test("390: the sheet puts the sections under each other in one column, with a line between each two", async () => {
  await withPage(
    async (page) => {
      await page.getByRole("button", { name: "Mehr zum Artikel" }).click();
      await page.locator('.k2-menu[data-presentation="sheet"]').waitFor();
      await settled(page);
      const placed = await groups(page);
      expect(placed).toHaveLength(5);
      // one column: the menu is no grid of columns there
      expect(await page.locator(".k2-menu").getAttribute("data-columns")).toBeNull();
      expect(new Set(placed.map((group) => group.x)).size).toBe(1);
      for (let index = 1; index < placed.length; index++) expect(placed[index]!.y).toBeGreaterThan(placed[index - 1]!.y);
      expect(
        await page
          .locator('.k2-menu[data-presentation="sheet"] > .k2-msep')
          .evaluateAll((all) => all.filter((line) => getComputedStyle(line).display !== "none").length),
      ).toBe(4);
    },
    { width: 390, touch: true },
  );
});

for (const width of [768, 820])
  test(`${width}: four columns asked, as many as the window has room for: no sideways scroll, rows and line follow`, async () => {
    await withPage(
      async (page) => {
        await open(page, "Mehr in vier Spalten");
        const box = await page.locator(".k2-menu[data-columns]").evaluate((menu) => {
          const rect = menu.getBoundingClientRect();
          return { right: rect.right, scroll: menu.scrollWidth > menu.clientWidth, columns: menu.getAttribute("data-columns") };
        });
        expect(box.columns).toBe("3");
        expect(box.scroll).toBe(false);
        expect(box.right).toBeLessThanOrEqual(width);
        expect((await groups(page)).map((group) => group.row)).toEqual(["0", "0", "0", "1"]);
        expect(await page.locator(".k2-menu[data-columns] > .k2-mgroup[data-row-start]").count()).toBe(1);
      },
      { width },
    );
  });

test("1440: four columns where there is room", async () => {
  await withPage(async (page) => {
    await open(page, "Mehr in vier Spalten");
    expect(await page.locator(".k2-menu").getAttribute("data-columns")).toBe("4");
    expect((await groups(page)).map((group) => group.row)).toEqual(["0", "0", "0", "0"]);
  });
});

test("Left and Right count every entry for the place, and a disabled one gives way to the next that can be chosen", async () => {
  await withPage(async (page) => {
    const focused = () => page.evaluate(() => document.activeElement?.querySelector(".k2-mi-label")?.textContent ?? "");
    await open(page, "Mehr mit Sperren");
    await page.getByRole("menuitem", { name: "A3" }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("B3");
    // the third place of "Drei" is disabled: the one before it
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("C2");
    await page.keyboard.press("ArrowLeft");
    expect(await focused()).toBe("B2");
    // the second place of "Eins" is disabled: the one after it
    await page.keyboard.press("ArrowLeft");
    expect(await focused()).toBe("A3");
    await page.getByRole("menuitem", { name: "A1" }).focus();
    // the first place of "Zwei" is disabled: the one after it
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toBe("B2");
  });
});

test("an entry with a description grows to its lines; the next entry stands below it", async () => {
  await withPage(async (page) => {
    await open(page, "Mehr mit Sperren");
    const [first, next] = await Promise.all(
      ["C1", "C2"].map((name) =>
        page.getByRole("menuitem", { name: new RegExp(`^${name}`) }).evaluate((entry) => entry.getBoundingClientRect().toJSON()),
      ),
    );
    expect(first!.height).toBeGreaterThan(34);
    expect(next!.top).toBeGreaterThanOrEqual(first!.bottom);
  });
});

test("a bar's folded buttons stand in the columns as a section of their own, not as loose cells", async () => {
  await withPage(async (page) => {
    await open(page, "Mehr im Kasten");
    const children = await page
      .locator(".k2-menu[data-columns]")
      .evaluate((menu) => [...menu.children].filter((child) => getComputedStyle(child).display !== "none").map((child) => child.className));
    expect(children.every((name) => name.includes("k2-mgroup"))).toBe(true);
    const folded = page.locator(".k2-menu[data-columns] > .k2-mgroup").first();
    expect(await folded.locator(".k2-mh").count()).toBe(0);
    expect(await folded.getByRole("menuitem", { name: "Duplizieren" }).count()).toBe(1);
    expect((await groups(page)).map((group) => group.row)).toEqual(["0", "0", "1"]);
  });
});

test("a window that takes the columns away and gives them back keeps every entry's element and the focus", async () => {
  await withPage(
    async (page) => {
      await open(page, "Mehr im Kasten");
      const entry = page.getByRole("menuitem", { name: "Duplizieren" });
      await entry.focus();
      await entry.evaluate((element) => {
        Reflect.set(window, "__entry", element);
      });
      const same = () =>
        page.evaluate(() => {
          const element: unknown = Reflect.get(window, "__entry");
          return element instanceof HTMLElement && element.isConnected && document.activeElement === element;
        });
      for (const [width, columns] of [
        [430, null],
        [440, "2"],
        [430, null],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction((want) => document.querySelector(".k2-menu")?.getAttribute("data-columns") === want, columns);
        await settled(page);
        expect(await same()).toBe(true);
      }
    },
    { width: 440 },
  );
});
