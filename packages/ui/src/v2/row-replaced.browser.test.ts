import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, openDemo } from "../../test/v2-behavior/harness";
import type { Kind, Place, When } from "../../test/v2-row-replaced.demo";

// What opens from inside a row (a menu, a submenu, a list of options, a panel, a question) and changes the entry, so
// that the list draws the row again, with the open thing in it (test/v2-row-replaced.demo.tsx): it leaves the page, and
// the button below the list can be pressed (#6799). And a menu that is open stays on its side of the button while the
// page moves a little, so a press on an entry arrives; one that opens at another place finds its side anew.
const css =
  readFileSync(resolve(import.meta.dir, "v2.css"), "utf8") +
  "html,body{margin:0;height:100%}#root{position:fixed;inset:0;overflow:auto}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-row-replaced"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const whens: When[] = ["now", "frame", "closing"];
const withPage = async (width: number, place: Place, run: (page: Page) => Promise<void>) => {
  const page = await openDemo(browser, bundle, css, {
    width,
    touch: width < 600,
    before: `window.__in = ${JSON.stringify(place)};`,
  });
  const errors = pageErrors(page);
  try {
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const rowOf = (page: Page, kind: Kind) =>
  page.locator(".k2-row:visible, tr:visible").filter({ has: page.getByText(`Werkstatt ${kind}`, { exact: true }) });
const button = (page: Page, kind: Kind) => rowOf(page, kind).getByRole("button", { name: `Recht: ${kind}`, exact: true });
type Press = { round: number; keys: boolean };
const press = async (page: Page, target: ReturnType<Page["locator"]>, keys: boolean) => {
  if (!keys) return target.click();
  await target.focus();
  await page.keyboard.press("Enter");
};
/** The values the rounds choose, so each one changes the entry. */
const level = (round: number) => (round % 2 === 0 ? "Lesen" : "Schreiben");
const tree = (round: number) => ["Birke", "Eiche", "Linde"][round % 3]!;
const pick = (page: Page, { round, keys }: Press) => press(page, page.getByRole("menuitemradio", { name: level(round) }), keys);
const option = async (page: Page, name: string, keys: boolean) => {
  const wanted = page.getByRole("option", { name });
  if (!keys) return wanted.click();
  await wanted.waitFor();
  for (let step = 0; step < 10 && (await page.getByRole("option", { name }).and(page.locator("[data-highlighted]")).count()) === 0; step++)
    await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
};
const take = (page: Page, keys: boolean) => press(page, page.getByRole("button", { name: "Übernehmen" }), keys);

const tips = (page: Page) => page.locator(".k2-tip[data-open]");

const choose: Record<Kind, (page: Page, how: Press) => Promise<void>> = {
  menu: async (page, how) => {
    await press(page, button(page, "menu"), how.keys);
    await pick(page, how);
  },
  words: async (page, how) => {
    await press(page, rowOf(page, "words").getByRole("button"), how.keys);
    await pick(page, how);
  },
  submenu: async (page, how) => {
    await press(page, button(page, "submenu"), how.keys);
    await press(page, page.getByRole("menuitem", { name: "Ändern" }), how.keys);
    await pick(page, how);
  },
  panel: async (page, how) => {
    await press(page, button(page, "panel"), how.keys);
    await press(page, page.getByRole("menuitem", { name: "Notiz" }), how.keys);
    await take(page, how.keys);
  },
  action: async (page, how) => {
    await press(page, button(page, "action"), how.keys);
    await pick(page, how);
  },
  context: async (page, how) => {
    if (how.keys) {
      await rowOf(page, "context").locator(".k2-row-open").focus();
      await page.keyboard.press("Shift+F10");
    } else await rowOf(page, "context").click({ button: "right" });
    await pick(page, how);
  },
  select: async (page, how) => {
    await press(page, rowOf(page, "select").getByRole("combobox"), how.keys);
    await option(page, level(how.round), how.keys);
  },
  search: async (page, how) => {
    await press(page, rowOf(page, "search").getByRole("combobox"), how.keys);
    await option(page, tree(how.round), how.keys);
  },
  combobox: async (page, how) => {
    await rowOf(page, "combobox").getByRole("combobox").fill(tree(how.round).slice(0, 3));
    await option(page, tree(how.round), how.keys);
  },
  date: async (page, how) => {
    await press(page, rowOf(page, "date").getByRole("button").last(), how.keys);
    await press(page, page.getByRole("grid").getByText(String(14 + how.round), { exact: true }), how.keys);
  },
  popover: async (page, how) => {
    await press(page, button(page, "popover"), how.keys);
    await take(page, how.keys);
  },
  tip: async (page, how) => {
    if (how.keys) return press(page, button(page, "tip"), true);
    await button(page, "tip").hover();
    // Core opens no tip on a button it pressed until the pointer has left it, and Safari tells nobody that it left a
    // button that went: the pointer comes twice.
    await page.mouse.move(1, 1);
    await button(page, "tip").hover();
    // a finger opens no tip
    if (await page.evaluate(() => matchMedia("(hover: hover)").matches)) await tips(page).waitFor();
    await button(page, "tip").click();
  },
  confirm: async (page, how) => {
    await press(page, button(page, "confirm"), how.keys);
    await press(page, page.getByRole("alertdialog").getByRole("button", { name: "Ändern" }), how.keys);
  },
};

/** What still stands over the page, but for the dialog the list is in and a tip under the resting pointer. */
const left = () =>
  [...document.querySelectorAll('[role="menu"], [role="listbox"], [role="alertdialog"], .k2-pop')]
    .filter((each) => each.getClientRects().length > 0)
    .map((each) => each.className || each.getAttribute("role"));
const rounds = async (page: Page, kind: Kind, keys: boolean) => {
  const found: string[] = [];
  for (const [round, when] of whens.entries()) {
    const before = await page.evaluate((when) => {
      window.__when = when;
      return { draws: window.__draws ?? 0, below: window.__below ?? 0 };
    }, when);
    await choose[kind](page, { round, keys });
    await page.waitForFunction((draws) => (window.__draws ?? 0) > draws, before.draws);
    // the tip of the button that went goes with it; the new button may show its own under the resting pointer
    if (kind === "tip" && !keys) {
      await page.mouse.move(1, 1);
      await tips(page).waitFor({ state: "detached" });
    }
    await page.waitForFunction(`(${left})().length === 0`).catch(async () => found.push(`${when}: left ${await page.evaluate(left)}`));
    // A second press in the place of the entry just chosen from a search belongs to it for half a second.
    if (!keys && (kind === "search" || kind === "combobox"))
      await page.waitForFunction((from) => performance.now() - from > 500, await page.evaluate(() => performance.now()));
    await page.getByRole("button", { name: "Weiter" }).click();
    if ((await page.evaluate(() => window.__below ?? 0)) !== before.below + 1) found.push(`${when}: the button below was not pressed`);
  }
  return found;
};

const kinds = Object.keys(choose) as Kind[];
for (const [width, keys] of [
  [1440, false],
  [1440, true],
  [390, false],
] as const)
  for (const kind of kinds) {
    // Safari sends no context menu event for Shift+F10
    if (kind === "context" && keys && browserName === "webkit") continue;
    test(`${kind}, ${width} px, ${keys ? "keys" : "pointer"}: gone after the choice, and the button below takes a click`, async () => {
      await withPage(width, keys ? "page" : "dialog", async (page) => {
        expect(await rounds(page, kind, keys)).toEqual([]);
      });
    }, 15_000);
  }

// a table's rows on the phone have no control of the app
for (const [place, widths] of [
  ["stays", [1440, 390]],
  ["virtual", [1440, 390]],
  ["table", [1440]],
  ["virtual-table", [1440]],
] as const)
  for (const width of widths)
    for (const kind of ["menu", "words"] as const)
      test(`${kind} in ${place}, ${width} px: gone after the choice, and the button below takes a click`, async () => {
        await withPage(width, place, async (page) => {
          expect(await rounds(page, kind, false)).toEqual([]);
        });
      }, 15_000);

for (const kind of ["words", "select"] as const)
  test(`${kind}: open above its button, it stays there when the page moves a little, and the press arrives`, async () => {
    await withPage(1440, "page", async (page) => {
      const trigger = rowOf(page, kind)
        .getByRole(kind === "words" ? "button" : "combobox")
        .first();
      const popup = page.locator(".k2-menu:visible");
      const box = async (of: ReturnType<Page["locator"]>) => (await of.boundingBox())!;
      // the button stands so low that the menu misses the room below it by 8 px
      await trigger.click();
      await settled(page);
      const tall = (await box(popup)).height;
      await page.keyboard.press("Escape");
      await popup.waitFor({ state: "detached" });
      const at = await box(trigger);
      const lower = Math.round(900 - tall - at.y - at.height - 4);
      await page.evaluate((px) => window.__lower?.(px), lower);
      await trigger.click();
      await settled(page);
      expect(await popup.getAttribute("data-side")).toBe("top");
      // 16 px up, as a line that appears in a centred dialog moves it, between the press and its release
      const entry = page.getByRole(kind === "words" ? "menuitemradio" : "option", { name: "Lesen" });
      const target = await box(entry);
      await page.mouse.move(target.x + 40, target.y + 6);
      await page.mouse.down();
      await page.evaluate((px) => window.__lower?.(px), lower - 16);
      await settled(page);
      const moved = await box(popup);
      expect([await popup.getAttribute("data-side"), moved.y < (await box(trigger)).y]).toEqual(["top", true]);
      await page.mouse.up();
      await popup.waitFor({ state: "detached" });
      expect(await rowOf(page, kind).textContent()).toContain("read");
      // opened again there, it takes the side it prefers
      await trigger.click();
      await settled(page);
      expect(await popup.getAttribute("data-side")).toBe("bottom");
    });
  });

test("a menu under the pointer stays on its side also when the page moves while it opens", async () => {
  await withPage(1440, "page", async (page) => {
    const trigger = rowOf(page, "menu").getByRole("button");
    const popup = page.locator(".k2-menu:visible");
    await trigger.click();
    await settled(page);
    const tall = (await popup.boundingBox())!.height;
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });
    const at = (await trigger.boundingBox())!;
    const lower = Math.round(900 - tall - at.y - at.height - 4);
    await page.evaluate((px) => window.__lower?.(px), lower);
    await settled(page);
    const below = (await trigger.boundingBox())!;
    // the pointer rests where the menu comes, above the button; the menu opens by the keyboard and the page moves at once
    await page.mouse.move(below.x + below.width / 2, below.y - 40);
    await trigger.focus();
    await page.keyboard.press("Enter");
    await popup.waitFor();
    await page.mouse.move(below.x + below.width / 2 - 4, below.y - 44);
    await page.evaluate((px) => window.__lower?.(px), lower - 16);
    await settled(page);
    expect(await popup.getAttribute("data-side")).toBe("top");
  });
});

test("a menu that no longer fits on its side goes to the other one", async () => {
  await withPage(1440, "page", async (page) => {
    const trigger = rowOf(page, "menu").getByRole("button");
    const at = (await trigger.boundingBox())!;
    await page.evaluate((px) => window.__lower?.(px), Math.round(880 - at.y - at.height));
    await trigger.click();
    const popup = page.locator(".k2-menu:visible");
    await settled(page);
    expect(await popup.getAttribute("data-side")).toBe("top");
    await page.evaluate(() => window.__lower?.(0));
    await settled(page);
    expect(await popup.getAttribute("data-side")).toBe("bottom");
  });
});

const side = (page: Page) => page.locator(".k2-menu:visible").first().getAttribute("data-side");
test("a second right-click in an area while its menu is open finds the side anew, and so does its submenu", async () => {
  await withPage(1440, "area", async (page) => {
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
  await withPage(1440, "menu-table", async (page) => {
    // the last row stands at the bottom of the window, the first one with room below it
    await page.evaluate(() => {
      const last = [...document.querySelectorAll("tbody tr")].at(-1)!.getBoundingClientRect();
      window.__lower?.(895 - last.bottom);
    });
    await settled(page);
    await rowOf(page, "confirm").click({ button: "right", position: { x: 300, y: 10 } });
    await settled(page);
    expect(await side(page)).toBe("top");
    await rowOf(page, "menu").click({ button: "right", position: { x: 700, y: 10 } });
    await page.waitForFunction(() => document.querySelector("tbody tr[data-menu-open]")?.textContent?.includes("Werkstatt menu"));
    await settled(page);
    expect(await side(page)).toBe("bottom");
  });
});
