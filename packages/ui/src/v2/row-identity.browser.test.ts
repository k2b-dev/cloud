import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, openDemo } from "../../test/v2-behavior/harness";
import type { Change, ListKind } from "../../test/v2-row-identity.demo";

// Which entry has the focus after a person used one and the list changed (test/v2-row-identity.demo.tsx, #6799): the
// same entry while it is there, else the next one, never one that only has the same name or has just arrived. A list
// with keys knows the entry wherever it stands; one without keys keeps to the place. The next press shows that it acts
// on that entry. And a menu that opens at a new place while it is open finds its side anew.
const css =
  readFileSync(resolve(import.meta.dir, "v2.css"), "utf8") +
  "html,body{margin:0;height:100%}#root{position:fixed;inset:0;overflow:auto}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-row-identity"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (list: ListKind, run: (page: Page) => Promise<void>) => {
  const page = await openDemo(browser, bundle, css, { width: 1440, before: `window.__list = ${JSON.stringify(list)};` });
  const errors = pageErrors(page);
  try {
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Way = "button" | "menu" | "context";
const rowOf = (page: Page, id: string) =>
  page.locator(".k2-row:visible, tr:visible").filter({ has: page.locator(`[data-entry="${id}"]:visible`) });
const press = async (page: Page, target: ReturnType<Page["locator"]>, keys: boolean) => {
  if (!keys) return target.click();
  await target.focus();
  await page.keyboard.press("Enter");
};
/** A person uses the entry `b`, the first "Kim". */
const use = async (page: Page, way: Way, keys: boolean) => {
  const row = rowOf(page, "b");
  if (way === "button") return press(page, row.getByRole("button", { name: "Drücken" }), keys);
  if (way === "menu") await press(page, row.getByRole("button", { name: "Mehr" }), keys);
  else if (keys) {
    await row.locator(".k2-row-open").focus();
    await page.keyboard.press("Shift+F10");
  } else await row.click({ button: "right", position: { x: 300, y: 10 } });
  await press(page, page.getByRole("menuitem", { name: "Ändern" }), keys);
};
const focused = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "the page";
    const row = active.closest(".k2-row, tr");
    return row?.querySelector("[data-entry]")?.getAttribute("data-entry") ?? active.className;
  });

const changes: Change[] = ["redrawn", "gone", "swapped", "moved"];
/** The entry that has the focus after each change. */
const expected: Record<Exclude<ListKind, "area">, Record<string, string>> = (() => {
  // a list with keys keeps the row, and a button drawn again in it takes the focus only when a person used it
  const known = { redrawn: "b", gone: "c", swapped: "c", moved: "b", "swapped later": "c", "redrawn, not used": "the page" };
  // the place: a row that moved away leaves it to the next one
  const place = { ...known, moved: "c", "redrawn, not used": "b" };
  // the one row that is a new object is not known to be the same one, when nobody used it
  const single = { ...place, "redrawn, not used": "c" };
  return {
    list: single,
    "list fresh": place,
    table: single,
    "table fresh": place,
    "table keyed": known,
    "virtual list": known,
  };
})();

for (const list of Object.keys(expected) as (keyof typeof expected)[])
  for (const way of ["button", "menu", "context"] as const)
    for (const keys of [false, true]) {
      // Safari sends no context menu event for Shift+F10; a table answers the keys itself
      if (way === "context" && keys && browserName === "webkit" && !list.startsWith("table")) continue;
      test(`${list}, ${way}, ${keys ? "keys" : "pointer"}: the focus stays with the entry, else goes to the next one`, async () => {
        const found: Record<string, string> = {};
        for (const change of changes)
          await withPage(list, async (page) => {
            await page.evaluate((change) => {
              window.__change = change;
            }, change);
            await use(page, way, keys);
            await page.waitForFunction(() => window.__used?.length === 1);
            await page.getByRole("menu").waitFor({ state: "detached" });
            await settled(page);
            found[change] = await focused(page);
          });
        // used without a change, and a refresh takes the entry away later and brings another one
        await withPage(list, async (page) => {
          await use(page, way, keys);
          await page.getByRole("menu").waitFor({ state: "detached" });
          await settled(page);
          await page.evaluate(() => window.__later?.("swapped"));
          await settled(page);
          found["swapped later"] = await focused(page);
        });
        await withPage(list, async (page) => {
          await rowOf(page, "b").getByRole("button", { name: "Drücken" }).focus();
          await page.evaluate(() => window.__later?.("redrawn"));
          await settled(page);
          found["redrawn, not used"] = await focused(page);
        });
        expect(found).toEqual(expected[list]);
      }, 30_000);
    }

for (const list of ["table fresh", "list fresh"] as const)
  test(`${list}: a second Enter changes the same entry again, not its namesake`, async () => {
    await withPage(list, async (page) => {
      await page.evaluate(() => {
        window.__change = "redrawn";
      });
      await use(page, "button", true);
      await settled(page);
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await page.evaluate(() => window.__used)).toEqual(["b", "b"]);
    });
  });

const side = (page: Page) => page.locator(".k2-menu:visible").first().getAttribute("data-side");
test("a second right-click in an area while its menu is open finds the side anew, and so does its submenu", async () => {
  await withPage("area", async (page) => {
    for (const [first, second] of [
      [
        [300, 880],
        [600, 400],
      ],
      [
        [1430, 880],
        [500, 300],
      ],
    ] as const) {
      await page.mouse.click(first[0], first[1], { button: "right" });
      await settled(page);
      expect(await side(page)).toBe("top");
      await page.getByRole("menuitem", { name: "Weitere" }).hover();
      await page.getByRole("menuitem", { name: "Drucken" }).waitFor();
      await settled(page);
      await page.mouse.click(second[0], second[1], { button: "right" });
      await settled(page);
      expect(await side(page)).toBe("bottom");
      expect((await page.locator(".k2-menu:visible").first().boundingBox())!.y).toBeGreaterThan(second[1]);
      await page.getByRole("menuitem", { name: "Weitere" }).hover();
      await page.getByRole("menuitem", { name: "Drucken" }).waitFor();
      await settled(page);
      expect(await page.locator(".k2-menu:visible").last().getAttribute("data-side")).toBe("right");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.getByRole("menu").first().waitFor({ state: "detached" });
    }
  });
});

test("a second right-click on another row of a table while its menu is open finds the side anew", async () => {
  await withPage("table keyed", async (page) => {
    // the last row stands at the bottom of the window, the first one with room below it
    await page.evaluate(() => {
      const last = [...document.querySelectorAll("tbody tr")].at(-1)!.getBoundingClientRect();
      document.querySelector<HTMLElement>(".k2-ui > div")!.style.paddingTop = `${16 + 895 - last.bottom}px`;
    });
    await settled(page);
    await rowOf(page, "f").click({ button: "right", position: { x: 300, y: 10 } });
    await settled(page);
    expect(await side(page)).toBe("top");
    await rowOf(page, "a").click({ button: "right", position: { x: 700, y: 10 } });
    await page.waitForFunction(() => document.querySelector("tbody tr[data-menu-open]")?.textContent?.includes("Anna"));
    await settled(page);
    expect(await side(page)).toBe("bottom");
  });
});
