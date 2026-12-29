import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-resting-mouse.client";
import type {} from "../../test/v2-selection-bar.client";

// Only a mouse that moves changes the choice in a menu or a list (#7205). WebKit reports a mouse at rest once more, with a
// `pointermove` at the same place, about 100 ms after something scrolled: a sheet that slides in, a list that follows the
// arrow keys. The entry that came under the mouse took the choice, and Enter did another deed than the chosen one.
// Chromium sends no such event, so the tests also send it by hand, as the log of WebKit showed it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bar: string;
let menus: string;
beforeAll(async () => {
  [bar, menus, browser] = await Promise.all([
    bundleV2Entry("v2-selection-bar.client.tsx", "dom"),
    bundleV2Entry("v2-resting-mouse.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Point = { x: number; y: number };
type Options = { width?: number; height?: number; client?: string; before?: (page: Page) => Promise<unknown> };
const withPage = async (run: (page: Page) => Promise<void>, { width = 1440, height = 900, client = menus, before }: Options = {}) => {
  // a small window on a computer that has a touch screen too: there WebKit reports a mouse at rest most often
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1024 });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div><div style="height: 200vh"></div></body></html>`,
    );
    await before?.(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const entries = '[role^="menuitem"], [role="option"]';
/** The words of the entry that Enter would take. */
const chosen = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-highlighted]")].at(-1)?.textContent?.trim() ?? "none");
/** The words of the entry at this place. */
const entryAt = (page: Page, at: Point) =>
  page.evaluate(({ at, entries }) => document.elementFromPoint(at.x, at.y)?.closest(entries)?.textContent?.trim() ?? "none", {
    at,
    entries,
  });
const did = (page: Page) => page.evaluate(() => window.__k2Rested);
const closeAll = async (page: Page) => {
  // a submenu closes before its menu
  for (let level = 0; level < 2; level++) await page.keyboard.press("Escape");
  await page.waitForFunction((entries) => ![...document.querySelectorAll(entries)].some((entry) => entry.checkVisibility()), entries);
};

/**
 * WebKit reports the mouse at rest again: once by itself, after a scroll of the page behind the menu, and once by hand,
 * which is the only one in Chromium. Gives the entry under the mouse.
 */
const reportAgain = async (page: Page, at: Point) => {
  if (browserName === "webkit") {
    await page.evaluate(() => {
      const state = window as Window & { __reported?: boolean };
      state.__reported = false;
      window.addEventListener("pointermove", () => (state.__reported = true), { once: true });
      document.scrollingElement!.scrollTop += 1;
    });
    await page.waitForFunction(() => (window as Window & { __reported?: boolean }).__reported);
  }
  await page.evaluate(({ x, y }) => {
    const under = document.elementFromPoint(x, y)!;
    const send = (type: string, relatedTarget: Element | null) =>
      under.dispatchEvent(
        new PointerEvent(type, { pointerType: "mouse", bubbles: true, cancelable: true, clientX: x, clientY: y, relatedTarget }),
      );
    send("pointerover", document.body);
    send("pointermove", null);
  }, at);
  return entryAt(page, at);
};

/** The middle of an entry that shows as a whole in the open menu, below the ones that the arrows choose. */
const spotInMenu = async (page: Page): Promise<Point> => {
  await settled(page);
  return page.evaluate((entries) => {
    const shown = [...document.querySelectorAll(entries)].flatMap((entry) => {
      const box = entry.getBoundingClientRect();
      const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      return entry.contains(document.elementFromPoint(at.x, at.y)) ? [at] : [];
    });
    const spot = shown[5] ?? shown[4];
    if (!spot) throw new Error(`only ${shown.length} entries show`);
    return spot;
  }, entries);
};

const button = (name: string) => async (page: Page) => {
  await page.getByRole("button", { name, exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.locator('[role="menu"]:focus-within').waitFor();
};
const submenu = (name: string, steps: number) => async (page: Page) => {
  await button(name)(page);
  for (let step = 0; step < steps; step++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await page.locator('[role="menu"][data-nested]:focus-within').waitFor();
};
const select = (name: string) => async (page: Page) => {
  await page.getByRole("combobox", { name }).focus();
  await page.keyboard.press("ArrowDown");
  await page.getByRole("option").first().waitFor();
};
const row = (page: Page) => page.locator(".k2-list .k2-row").first();
/** A finger held on the row; Playwright drives touch in WebKit only as a whole tap. */
const longPress = async (page: Page) => {
  const box = (await row(page).boundingBox())!;
  const send = (type: string) =>
    row(page).dispatchEvent(type, {
      pointerId: 7,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      clientX: box.x + box.width / 2,
      clientY: box.y + box.height / 2,
    });
  await send("pointerdown");
  await page.locator('[role="menu"]').waitFor();
  await send("pointerup");
};

for (const [name, open, width, height = 900] of [
  ["a sheet at 320 px", button("Taten"), 320],
  ["a sheet at 390 px", button("Taten"), 390],
  ["a menu beside its button", button("Taten"), 1440],
  ["a sheet with groups", button("Gruppen"), 390],
  ["a menu with groups", button("Gruppen"), 1440],
  ["a submenu in a sheet", submenu("Seitlich", 0), 390],
  ["a submenu to the side", submenu("Seitlich", 0), 1440],
  ["a submenu below its entry", submenu("Darunter", 6), 1440, 480],
  ["a sheet from a long press", longPress, 390],
  ["a menu from a long press", longPress, 1440],
  ["the list of a Select in a sheet", select("Lager"), 390],
  ["the list of a Select", select("Lager"), 1440],
  ["the list of a Select with a search in a small window", select("Gesucht"), 390],
  ["the list of a Select with a search", select("Gesucht"), 1440],
] as const)
  test(`${name}: a mouse at rest leaves the choice to the arrows, and its first pixel takes it`, async () => {
    await withPage(
      async (page) => {
        // the mouse waits where an entry will stand
        await open(page);
        const spot = await spotInMenu(page);
        await closeAll(page);
        await page.mouse.move(spot.x, spot.y);

        /** Gives the entry the arrows chose and the one under the mouse. */
        const chooseByKeys = async (steps: number) => {
          await open(page);
          await settled(page);
          for (let step = 0; step < steps; step++) await page.keyboard.press("ArrowDown");
          const byKeys = await chosen(page);
          const under = await reportAgain(page, spot);
          expect(under).not.toBe("none");
          expect(under).not.toBe(byKeys);
          expect(await chosen(page)).toBe(byKeys);
          return { byKeys, under };
        };
        /** Enter closes the menu and does this entry's deed. */
        const enter = async (words: string) => {
          const before = (await did(page)).length;
          await page.keyboard.press("Enter");
          await page.waitForFunction((count) => window.__k2Rested.length > count, before);
          expect((await did(page)).slice(before)).toEqual([words]);
        };

        await enter((await chooseByKeys(2)).byKeys);
        await closeAll(page);
        // a Select opens at its value now, so one step
        const { under } = await chooseByKeys(1);
        await page.mouse.move(spot.x + 1, spot.y);
        expect(await chosen(page)).toBe(under);
        await enter(under);
      },
      { width, height },
    );
  }, 30_000);

// the steps of #7205. WebKit reports the mouse about 100 ms after the sheet starts to slide, and the wrong deed came only
// if the sheet had reached the mouse by then: in about one of eight rounds, so the test takes many side by side
test("320 px: the entry that the arrow key chose in the menu of the selection bar is done, with the mouse left on its button", async () => {
  const rounds = async (page: Page) => {
    await page.evaluate("window.__sel.words(true)");
    const more = page.getByRole("toolbar").getByRole("button", { name: "Weitere Aktionen", exact: true });
    for (let round = 0; round < 5; round++) {
      await page.evaluate("window.__sel.did.length = 0; window.__sel.choose(5)");
      await settled(page);
      await more.click();
      await page.locator('[role="menu"]:focus-within').waitFor();
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(500); // settled: the steps wait for as long as WebKit takes to report the mouse again
      await page.keyboard.press("Enter");
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(await page.evaluate<string>("window.__sel.did.join()")).toBe("Als CSV-Datei mit allen Feldern exportieren");
    }
  };
  await Promise.all(Array.from({ length: 6 }, () => withPage(rounds, { width: 320, client: bar })));
}, 60_000);

// a long list follows the arrows, and every scroll makes WebKit report the mouse again
test("a list that scrolls with the arrow keys under a mouse at rest goes on from the option they chose", async () => {
  await withPage(async (page) => {
    await select("Lager")(page);
    const spot = await spotInMenu(page);
    await closeAll(page);
    await page.mouse.move(spot.x, spot.y);
    await select("Lager")(page);
    await settled(page);
    for (let option = 2; option <= 30; option++) {
      await page.keyboard.press("ArrowDown");
      if (option % 5 === 0) await reportAgain(page, spot);
      expect(await chosen(page)).toBe(`Lager ${option}`);
    }
  });
}, 30_000);

for (const [name, width] of [
  ["a sheet from a right-click", 390],
  ["a menu at the pointer that moves under it", 1440],
] as const)
  test(`${name}: the mouse that opened it and rests leaves the choice to the arrows`, async () => {
    await withPage(
      async (page) => {
        const box = (await row(page).boundingBox())!;
        const at = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        await page.mouse.click(at.x, at.y, { button: "right" });
        await page.locator('[role="menu"]:focus-within').waitFor();
        await settled(page);
        // a menu at the pointer never covers it by itself: it has to grow or to be pushed there, as by the window's edge
        if (width === 1440) await page.locator('[role="menu"]').evaluate((menu) => (menu.style.translate = "-60px -200px"));
        await page.keyboard.press("ArrowDown");
        const byKeys = await chosen(page);
        const under = await reportAgain(page, at);
        expect(under).not.toBe("none");
        expect(under).not.toBe(byKeys);
        expect(await chosen(page)).toBe(byKeys);
        await page.mouse.move(at.x + 1, at.y);
        expect(await chosen(page)).toBe(under);
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => window.__k2Rested.length === 1);
        expect(await did(page)).toEqual([under]);
      },
      { width, height: width === 390 ? 480 : 900 },
    );
  }, 30_000);

/** A menu beside its button with its second entry chosen, and a mouse at rest that is about to come under it. */
const besideTheMenu = async (page: Page, rest: (beside: Point) => Promise<Point>) => {
  await button("Taten")(page);
  const spot = await spotInMenu(page);
  const beside = { x: spot.x + 400, y: spot.y };
  await page.mouse.move(beside.x, beside.y);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  const at = await rest(beside);
  expect(await chosen(page)).toBe("Tat 2");
  await page.locator('[role="menu"]').evaluate((menu, by) => (menu.style.translate = `${by}px`), at.x - spot.x);
  const under = await reportAgain(page, at);
  expect(under).toStartWith("Tat ");
  expect(under).not.toBe("Tat 2");
  expect(await chosen(page)).toBe("Tat 2");
  await page.mouse.move(at.x + 1, at.y);
  expect(await chosen(page)).toBe(under);
};

test("a turn of the wheel that scrolls nothing is no movement", async () => {
  await withPage((page) =>
    besideTheMenu(page, async (beside) => {
      await page.mouse.wheel(0, 40);
      return beside;
    }),
  );
}, 30_000);

test("a small move beside the menu, which the menu never hears of, is over once the mouse rests again", async () => {
  await withPage((page) =>
    besideTheMenu(page, async (beside) => {
      await page.mouse.move(beside.x + 3, beside.y);
      return { x: beside.x + 3, y: beside.y };
    }),
  );
}, 30_000);

test("a mouse that went on inside a frame rests where it stopped there", async () => {
  await withPage((page) =>
    besideTheMenu(page, async (beside) => {
      await page.evaluate(({ x, y }) => {
        const frame = document.createElement("iframe");
        frame.style.cssText = `position: fixed; border: 0; left: ${x + 20}px; top: ${y - 60}px; width: 200px; height: 120px;`;
        document.body.append(frame);
      }, beside);
      await page.mouse.move(beside.x + 40, beside.y);
      await page.mouse.move(beside.x + 80, beside.y);
      return { x: beside.x + 80, y: beside.y };
    }),
  );
}, 30_000);

test("a mouse that stood there before the page's code ran rests, and its first pixel takes the choice", async () => {
  let spot = { x: 0, y: 0 };
  await withPage(async (page) => {
    await button("Taten")(page);
    spot = await spotInMenu(page);
  });
  await withPage(
    async (page) => {
      await button("Taten")(page);
      await settled(page);
      const under = await reportAgain(page, spot);
      expect(under).not.toBe("none");
      expect(await chosen(page)).toBe("Tat 1");
      await page.mouse.move(spot.x + 1, spot.y);
      expect(await chosen(page)).toBe(under);
    },
    { before: (page) => page.mouse.move(spot.x, spot.y) },
  );
}, 30_000);

test("a menu that moves away under a mouse at rest keeps its choice; a mouse that leaves the menu takes it away", async () => {
  await withPage(async (page) => {
    await button("Taten")(page);
    const spot = await spotInMenu(page);
    await page.mouse.move(spot.x, spot.y);
    await page.keyboard.press("Home");
    const leave = (by: number) =>
      page.locator('[role="menu"]').evaluate(
        (menu, { x, y, by }) => {
          menu.style.translate = "600px";
          menu.dispatchEvent(
            new PointerEvent("pointerleave", { pointerType: "mouse", clientX: x + by, clientY: y, relatedTarget: document.body }),
          );
        },
        { ...spot, by },
      );
    await leave(0);
    expect(await chosen(page)).toBe("Tat 1");
    await leave(300);
    expect(await chosen(page)).toBe("none");
  });
}, 30_000);

// the menu makes room for a submenu below its last entry, and goes back down as that closes (#6489)
test("a menu that goes back down from under a mouse at rest keeps the entry whose submenu closed", async () => {
  await withPage(
    async (page) => {
      const top = () => page.locator('[role="menu"]:not([data-nested])').evaluate((menu) => menu.getBoundingClientRect().top);
      await button("Darunter")(page);
      await settled(page);
      const low = await top();
      await closeAll(page);
      await submenu("Darunter", 6)(page);
      await settled(page);
      const high = await top();
      expect(low - high).toBeGreaterThan(12);
      const box = (await page.locator('[role="menu"]:not([data-nested])').boundingBox())!;
      await closeAll(page);
      await submenu("Darunter", 6)(page);
      await settled(page);
      // here stands only the menu that made room, above its first entry
      await page.mouse.move(Math.round(box.x + box.width / 2), Math.round(high + 3));
      await page.evaluate(() => {
        const state = window as Window & { __left?: boolean };
        window.addEventListener("pointerleave", (event) => (state.__left ||= (event.target as Element).role === "menu"), true);
      });
      await page.keyboard.press("ArrowLeft");
      await page.locator('[role="menu"][data-nested]').waitFor({ state: "detached" });
      // a scroll of the page makes WebKit look again at what is under the mouse
      await page.evaluate(() => document.scrollingElement!.scrollBy(0, 1));
      await page.waitForFunction(() => (window as Window & { __left?: boolean }).__left);
      expect(await chosen(page)).toBe("Exportieren");
    },
    { height: 480 },
  );
}, 30_000);

test("a sheet that still slides: the first pixel chooses the entry that is under the mouse at that moment", async () => {
  await withPage(
    async (page) => {
      await button("Taten")(page);
      const spot = await spotInMenu(page);
      await closeAll(page);
      await page.mouse.move(spot.x, spot.y);
      // settled: the listener reads at each move, and the sheet that still slides is the subject
      await page.evaluate(() => {
        const state = window as Window & { __slid?: { under?: string; chosen?: string; top: number } };
        window.addEventListener("pointermove", (event) => {
          const under = (event.target as Element).closest('[role="menuitem"]');
          if (!event.isTrusted || !under || state.__slid) return;
          state.__slid = {
            under: under.textContent ?? "",
            chosen: document.querySelector("[data-highlighted]")?.textContent ?? "",
            top: document.querySelector('[role="menu"]')!.getBoundingClientRect().top,
          };
        });
      });
      await page.getByRole("button", { name: "Taten", exact: true }).focus();
      await page.keyboard.press("Enter");
      for (let step = 1; !(await page.evaluate(() => "__slid" in window)) && step < 60; step++)
        await page.mouse.move(spot.x + (step % 2), spot.y);
      await settled(page);
      const found = await page.evaluate(() => ({
        ...(window as Window & { __slid?: { under?: string; chosen?: string; top: number } }).__slid!,
        end: document.querySelector('[role="menu"]')!.getBoundingClientRect().top,
      }));
      expect(found.chosen).toBe(found.under);
      expect(found.top).toBeGreaterThan(found.end);
    },
    { width: 390 },
  );
}, 30_000);

test("a press without a movement before it does the entry under the mouse", async () => {
  for (const [name, open] of [
    ["Tat", button("Taten")],
    ["Lager", select("Lager")],
  ] as const)
    await withPage(
      async (page) => {
        await open(page);
        const spot = await spotInMenu(page);
        await closeAll(page);
        await page.mouse.move(spot.x, spot.y);
        await open(page);
        await settled(page);
        const under = await entryAt(page, spot);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForFunction(() => window.__k2Rested.length === 1);
        expect(under).toStartWith(name);
        expect(await did(page)).toEqual([under]);
      },
      { width: 390 },
    );
}, 30_000);

test("a mouse goes diagonally over other entries into the submenu, and a pen chooses as before", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Seitlich", exact: true }).click();
    await page.locator('[role="menu"]:focus-within').waitFor();
    await settled(page);
    const parent = (await page.getByRole("menuitem", { name: "Verschieben nach" }).boundingBox())!;
    await page.mouse.move(parent.x + parent.width - 60, parent.y + parent.height / 2);
    await page.locator('[role="menu"][data-nested]').waitFor();
    await settled(page);
    const goal = (await page.getByRole("menuitem", { name: "Ziel 4" }).boundingBox())!;
    const from = { x: parent.x + parent.width - 60, y: parent.y + parent.height / 2 };
    const to = { x: goal.x + 20, y: goal.y + goal.height / 2 };
    const crossed = new Set<string>();
    for (let step = 1; step <= 12; step++) {
      const at = { x: from.x + ((to.x - from.x) * step) / 12, y: from.y + ((to.y - from.y) * step) / 12 };
      await page.mouse.move(at.x, at.y);
      crossed.add(await entryAt(page, at)); // settled: what the mouse crosses on its way is the subject
    }
    expect([...crossed].some((words) => words.startsWith("Rest"))).toBe(true);
    expect(await chosen(page)).toBe("Ziel 4");
    // a pen that has not moved since its last report is core's own matter
    const pen = page.getByRole("menuitem", { name: "Ziel 6" });
    await settled(page);
    const box = (await pen.boundingBox())!;
    await pen.dispatchEvent("pointermove", { pointerType: "pen", clientX: box.x + 5, clientY: box.y + 5 });
    expect(await chosen(page)).toBe("Ziel 6");
  });
}, 30_000);
