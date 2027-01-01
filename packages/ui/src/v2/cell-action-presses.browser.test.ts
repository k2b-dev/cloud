import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../test/browser";
import type {} from "../../test/v2-cell-actions.client";
import type { CellsLook } from "../../test/v2-cell-actions.fixture";
import { cellPages, log, type OpenOptions, row } from "../../test/v2-cell-actions.page";

// What a person's presses do in a column of actions (#7368): one press runs an action once, also when it is made in
// haste, and never opens the row. The page's clock stands still, so each test says how much time passes.

// the page's clock says what time passes, so a busy machine may take longer
setDefaultTimeout(30_000);

let pages: Awaited<ReturnType<typeof cellPages>>;
beforeAll(async () => {
  pages = await cellPages();
}, launchHookMs);
afterAll(async () => pages?.close());

const within = async (look: Partial<CellsLook>, run: (page: Page) => Promise<void>, options: OpenOptions = {}) => {
  const { page, errors, live } = await pages.open({ scene: "work", ...look }, { still: true, ...options });
  try {
    await live();
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const cell = (page: Page, name: string) => row(page, name).locator("td[data-actions]").first();
/** A place in the first half of the cell with two words: the first action, and the whole result later. */
const place = async (page: Page, name: string) => {
  await settled(page);
  const box = (await cell(page, name).boundingBox())!;
  return { x: Math.round(box.x + 30), y: Math.round(box.y + box.height / 2) };
};
type Point = { x: number; y: number };
/** Clicks as fast as a hurried person: `gap` ms from one to the next. */
const hurry = async (page: Page, { x, y }: Point, times: number, gap = 60) => {
  await page.mouse.move(x, y);
  for (let click = 1; click <= times; click += 1) {
    await page.mouse.down({ clickCount: click });
    await page.mouse.up({ clickCount: click });
    await page.clock.runFor(gap);
  }
};
/** Scrolls what holds the list, as the page itself does, by so many pixels or to its end; returns where it stands then. */
const scrollList = async (page: Page, by: number) => {
  await settled(page);
  return page.evaluate((by) => {
    let area = document.querySelector(".k2-table")!;
    while (area.parentElement && !(area.scrollHeight > area.clientHeight && getComputedStyle(area).overflowY !== "visible"))
      area = area.parentElement;
    // even the same place, set again, stops a wheel that is still turning
    if (by) area.scrollTop += by;
    return area.scrollTop;
  }, by);
};
const away = (page: Page) => page.mouse.move(1439, 519);
const words = (page: Page, name: string) => cell(page, name).innerText();

for (const delay of [-1, 0, 50, 300, 900])
  for (const [times, name, id] of [
    [2, "Oak shelf", "o1"],
    [3, "Walnut table", "o2"],
    [24, "Ash bench", "o3"],
  ] as const)
    test(`${times} quick clicks approve once when the answer takes ${delay < 0 ? "no time" : `${delay} ms`}`, () =>
      within({ delay }, async (page) => {
        const at = await place(page, name);
        await hurry(page, at, times);
        expect(await log(page)).toEqual([`approve ${id}`]);
        // the clicks go on while the answer arrives
        await hurry(page, at, 4, Math.max(20, delay / 3));
        expect(await log(page)).toEqual([`approve ${id}`]);
        expect(await words(page, name)).toContain("Approved, 14:20");
      }));

test("a person who comes back takes it back with one click, and the next quick ones do nothing", () =>
  within({ delay: -1 }, async (page) => {
    const at = await place(page, "Oak shelf");
    await hurry(page, at, 2);
    await away(page);
    await hurry(page, at, 5);
    expect(await log(page)).toEqual(["approve o1", "undo o1"]);
    expect(await words(page, "Oak shelf")).toContain("Reject");
  }));

for (const answer of ["gone", "last"] as const)
  test(`quick clicks reach no other row when the row ${answer === "gone" ? "leaves" : "moves to the end"}`, () =>
    within({ answer, delay: 50 }, async (page) => {
      const at = await place(page, "Oak shelf");
      await hurry(page, at, 24);
      expect(await log(page)).toEqual(["approve o1"]);
      expect((await place(page, "Walnut table")).y).toBe(at.y);
      // 0.8 s without a click, and the row that came is as pressable as any other
      await page.clock.runFor(800);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", "approve o2"]);
    }));

test("a failure under quick clicks does not try again by itself; the whole cell does so on purpose", () =>
  within({ answer: "failed", delay: 50 }, async (page) => {
    const at = await place(page, "Oak shelf");
    await hurry(page, at, 24);
    expect(await log(page)).toEqual(["approve o1"]);
    await settled(page);
    const box = (await cell(page, "Oak shelf").boundingBox())!;
    await away(page);
    // at the far end of the cell, where the second word stood
    await hurry(page, { x: Math.round(box.x + box.width - 5), y: at.y }, 3);
    expect(await log(page)).toEqual(["approve o1", "retry o1"]);
  }));

// The rest after a click covers the moment until the application shows "running", so it needs no word from the app.
for (const times of [2, 3, 24])
  test(`${times} quick clicks approve once in an app that shows "running" only after 300 ms`, () =>
    within({ late: 300, delay: 300 }, async (page) => {
      const at = await place(page, "Oak shelf");
      await page.mouse.click(at.x, at.y);
      expect(await words(page, "Oak shelf")).toContain("Reject");
      await hurry(page, at, times - 1);
      await page.clock.runFor(700);
      expect(await log(page)).toEqual(["approve o1"]);
      expect(await words(page, "Oak shelf")).toContain("Approved, 14:20");
    }));

test("clicks a script sends without a pause between them run the action once", () =>
  within({ delay: -1 }, async (page) => {
    await cell(page, "Oak shelf").evaluate((element) => {
      for (let click = 0; click < 24; click += 1) element.querySelector<HTMLElement>(".k2-act")?.click();
    });
    expect(await log(page)).toEqual(["approve o1"]);
  }));

test("the rest ends after 0.8 s without a click, and every click begins it anew", () =>
  within({ delay: -1 }, async (page) => {
    const { x, y } = await place(page, "Oak shelf");
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    for (let click = 0; click < 4; click += 1) {
      await page.clock.runFor(790);
      await page.mouse.click(x, y);
    }
    expect(await log(page)).toEqual(["approve o1"]);
    await page.clock.runFor(801);
    await page.mouse.click(x, y);
    expect(await log(page)).toEqual(["approve o1", "undo o1"]);
  }));

test("the rest ends when the pointer leaves the cell, and moving inside the cell does not end it", () =>
  within({ delay: -1 }, async (page) => {
    const { x, y } = await place(page, "Oak shelf");
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    await page.mouse.move(x + 90, y + 3);
    await page.mouse.click(x + 90, y + 3);
    expect(await log(page)).toEqual(["approve o1"]);
    await page.mouse.move(x, y + 60);
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    expect(await log(page)).toEqual(["approve o1", "undo o1"]);
  }));

test("an answer that arrives after the pointer left and came back still rests", () =>
  within({ delay: 300 }, async (page) => {
    const { x, y } = await place(page, "Oak shelf");
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    await page.mouse.move(x, y + 100);
    await page.clock.runFor(200);
    await page.mouse.move(x, y);
    await page.clock.runFor(110);
    expect(await words(page, "Oak shelf")).toContain("Approved");
    await page.mouse.click(x, y);
    expect(await log(page)).toEqual(["approve o1"]);
  }));

test("a refetch that draws the rows again does not end the rest", () =>
  within({ delay: -1 }, async (page) => {
    const { x, y } = await place(page, "Oak shelf");
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    await page.evaluate(() => window.__cellActions.refresh());
    await hurry(page, { x, y }, 5);
    expect(await log(page)).toEqual(["approve o1"]);
  }));

for (const delay of [-1, 50])
  test(`columns that are built anew with every state do not end the rest, ${delay < 0 ? "with the answer at once" : "with an answer after 50 ms"}`, () =>
    within({ delay, rebuilt: true }, async (page) => {
      await hurry(page, await place(page, "Oak shelf"), 24);
      expect(await log(page)).toEqual(["approve o1"]);
    }));

test("a turn of the wheel that leaves the pointer on the action does not end the rest", () =>
  within({ delay: -1, count: 40 }, async (page) => {
    const { x, y } = await place(page, "Oak shelf");
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    for (let turn = 0; turn < 3; turn += 1) {
      await page.mouse.wheel(0, 4);
      await settled(page);
      await page.mouse.click(x, y);
    }
    expect(await scrollList(page, 0)).toBe(12);
    expect(await log(page)).toEqual(["approve o1"]);
  }));

// After 0.8 s the rest of a click is over. The answer that comes later begins one of its own, whatever scrolled meanwhile.
for (const scene of ["work", "long"] as const)
  for (const by of ["the wheel", "the page", "another area"] as const)
    test(`${scene}: an answer after 0.9 s rests, also when ${by} scrolled a little before it`, () =>
      within({ scene, delay: 900, count: 40 }, async (page) => {
        const at = await place(page, "Ash bench");
        await page.mouse.move(at.x, at.y);
        await page.mouse.click(at.x, at.y);
        await page.clock.runFor(850);
        if (by === "the wheel") await page.mouse.wheel(0, 4);
        else if (by === "the page") await scrollList(page, 4);
        else
          await page.evaluate(() => {
            const area = document.body.appendChild(document.createElement("div"));
            area.setAttribute("style", "position: fixed; right: 0; bottom: 0; width: 90px; height: 60px; overflow: auto");
            area.appendChild(document.createElement("div")).setAttribute("style", "height: 900px");
            area.scrollTop = 4;
          });
        await settled(page);
        await page.clock.runFor(60);
        expect(await words(page, "Ash bench")).toContain("Approved");
        if (by !== "another area") expect(await scrollList(page, 0)).toBe(4);
        await hurry(page, at, 3);
        expect(await log(page)).toEqual(["approve o3"]);
        await page.clock.runFor(801);
        await page.mouse.click(at.x, at.y);
        expect(await log(page)).toEqual(["approve o3", "undo o3"]);
      }));

test("a row that somebody else takes away does not hand a click to the next one", () =>
  within({}, async (page) => {
    const { x, y } = await place(page, "Oak shelf");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.evaluate(() => window.__cellActions.remove("o1"));
    await page.mouse.up();
    await page.mouse.click(x, y);
    expect(await log(page)).toEqual([]);
  }));

/** The action under a point, by its name. */
const under = async (page: Page, { x, y }: Point) => {
  await settled(page);
  return page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".k2-act")?.getAttribute("aria-label") ?? "", [x, y] as const);
};

// Nobody moved the pointer, and another row stands under it: whoever just clicks meant the row before.
const moves: Record<string, (page: Page) => Promise<unknown>> = {
  "a row at the end of the list goes": (page) => page.evaluate(() => window.__cellActions.remove("o40")),
  "a line appears above the table": (page) =>
    page.evaluate(() => {
      const line = document.createElement("div");
      line.setAttribute("style", "flex: none; height: 41px");
      document.querySelector(".k2-scroll")!.before(line);
    }),
  "the page scrolls the list by a row": (page) => scrollList(page, -41),
};
for (const [what, move] of Object.entries(moves))
  for (const before of ["nothing", "the wheel", "Tab"])
    test(`a click means the row that stood there when ${what}, after ${before}`, () =>
      within({ count: 40 }, async (page) => {
        const at = await place(page, "Maple chair");
        await page.mouse.move(at.x, at.y);
        const end = await scrollList(page, 9000);
        expect(end).toBeGreaterThan(400);
        await settled(page);
        if (before === "the wheel") {
          await page.mouse.wheel(0, -4);
          while ((await scrollList(page, 0)) > end - 4);
        }
        if (before === "Tab") await page.keyboard.press("Tab");
        await page.clock.runFor(1000);
        await settled(page);
        const meant = await under(page, at);
        expect(meant).toStartWith("Approve: ");
        await move(page);
        await settled(page);
        const now = await under(page, at);
        expect(now).toStartWith("Approve: ");
        expect(now).not.toBe(meant);
        await page.mouse.click(at.x, at.y);
        await page.clock.runFor(290);
        await page.mouse.click(at.x, at.y);
        expect(await log(page)).toEqual([]);
        // whoever clicks after 0.3 s has seen it
        await page.clock.runFor(301);
        await page.mouse.click(at.x, at.y);
        expect(await log(page)).toEqual([expect.stringMatching(/^approve o\d+$/)]);
        expect(await under(page, at)).not.toBe(now);
      }));

test("a switch can be pressed again at once, and a symbol beside it as well", () =>
  within({}, async (page) => {
    const parts = row(page, "Oak shelf").locator("td[data-actions]").last().locator(".k2-act");
    const [first, , last] = await Promise.all([0, 1, 2].map((at) => parts.nth(at).boundingBox()));
    const middle = (box: typeof first) => ({ x: box!.x + 22, y: box!.y + 20 });
    await hurry(page, middle(first), 4, 40);
    await page.mouse.click(middle(last).x, middle(last).y);
    expect(await log(page)).toEqual([...Array.from({ length: 4 }, () => "bookmark o1"), "delete o1"]);
  }));

test("no press in a cell of actions opens the row, wherever it begins and ends", () =>
  within({ scene: "states" }, async (page) => {
    // every state, the blocked symbol and the empty place among them; two pixels from each edge and in the middle
    for (const name of ["Oak shelf", "Walnut table", "Ash bench", "Maple chair", "Pine door", "Birch frame"]) {
      await settled(page);
      for (const box of await row(page, name)
        .locator("td[data-actions]")
        .evaluateAll((cells) => cells.map((element) => element.getBoundingClientRect().toJSON() as DOMRect)))
        for (const x of [box.left + 0.5, box.left + 2, box.left + box.width / 2, box.right - 1]) await page.mouse.click(x, box.top + 5);
    }
    expect((await log(page)).filter((line) => line.startsWith("open"))).toEqual([]);
    // a press that begins on an action and ends on the row's text, and the other way round
    const { x, y } = await place(page, "Cedar box");
    const customer = (await row(page, "Cedar box").getByText("Maple and Stone").boundingBox())!;
    const before = await log(page);
    for (const [from, to] of [
      [x, customer.x + 5],
      [customer.x + 5, x],
    ] as const) {
      await page.mouse.move(from, y);
      await page.mouse.down();
      await page.mouse.move(to, y);
      await page.mouse.up();
    }
    const dragged = (await log(page)).slice(before.length);
    expect(dragged.filter((line) => !line.startsWith("open"))).toEqual([]);
    expect(dragged.length).toBeLessThanOrEqual(1);
    // the row's own text still opens it
    await page.mouse.click(customer.x + 5, y);
    expect((await log(page)).at(-1)).toBe("open o7");
  }));

test("a double tap on a touch screen approves once", () =>
  within(
    { delay: -1 },
    async (page) => {
      const { x, y } = await place(page, "Oak shelf");
      for (let tap = 0; tap < 4; tap += 1) {
        await page.touchscreen.tap(x, y);
        await page.clock.runFor(120);
      }
      expect(await log(page)).toEqual(["approve o1"]);
      await page.clock.runFor(800);
      await page.touchscreen.tap(x, y);
      expect(await log(page)).toEqual(["approve o1", "undo o1"]);
    },
    { width: 1180, touch: true },
  ));

const focusOn = async (page: Page, name: string, index = 0) => cell(page, name).locator(".k2-act").nth(index).focus();
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName);
/** What the page's live regions read out since it opened. */
const said = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-politeness]")].map((region) => region.textContent?.trim()).filter(Boolean));

test("the keyboard reaches every action, names it with its row and keeps the focus in the cell", () =>
  within({ delay: 300 }, async (page) => {
    await row(page, "Oak shelf").locator(".k2-row-open").focus();
    const reached: (string | undefined)[] = [];
    for (let step = 0; step < 6; step += 1) {
      await page.keyboard.press("Tab");
      reached.push(await focused(page));
    }
    expect(reached).toEqual([
      "Approve: Oak shelf",
      "Reject: Oak shelf",
      "Hand over: Oak shelf",
      "Bookmark: Oak shelf",
      "Print: Oak shelf",
      "Delete: Oak shelf",
    ]);
    await focusOn(page, "Oak shelf", 1);
    // the second word leaves with its focus: the state takes it
    await focusOn(page, "Oak shelf");
    await page.keyboard.press("Enter");
    expect(await focused(page)).toBe("Approving…: Oak shelf");
    expect(await cell(page, "Oak shelf").locator(".k2-act").getAttribute("aria-busy")).toBe("true");
    await page.clock.runFor(310);
    expect(await focused(page)).toBe("Approved, 14:20. Undo: Oak shelf");
    await page.clock.runFor(300);
    expect((await said(page)).at(-1)).toEndWith("Approved, 14:20. Undo: Oak shelf");
    // the keyboard rests as the pointer does
    await page.keyboard.press("Enter");
    expect(await log(page)).toEqual(["approve o1"]);
    await page.clock.runFor(810);
    await page.keyboard.press("Enter");
    expect(await log(page)).toEqual(["approve o1", "undo o1"]);
    expect(await focused(page)).toBe("Approve: Oak shelf");
  }));

test('quick keys approve once in an app that shows "running" only after 300 ms', () =>
  within({ late: 300, delay: 300 }, async (page) => {
    await focusOn(page, "Oak shelf");
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("Enter");
      await page.clock.runFor(60);
    }
    expect(await log(page)).toEqual(["approve o1"]);
  }));

test("Enter held down approves once, also when the row leaves and the focus moves on", () =>
  within({ delay: -1, answer: "gone" }, async (page) => {
    await focusOn(page, "Oak shelf");
    for (let repeat = 0; repeat < 12; repeat += 1) {
      await page.keyboard.down("Enter");
      await page.clock.runFor(30);
    }
    await page.keyboard.up("Enter");
    expect(await log(page)).toEqual(["approve o1"]);
    expect(await focused(page)).toBe("Approve: Walnut table");
    await page.keyboard.press("Enter");
    expect(await log(page)).toEqual(["approve o1"]);
    // Tab is a new intention
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await log(page)).toEqual(["approve o1", "reject o2"]);
  }));

test("a failure is read out with its reason, and a blocked action says why", () =>
  within({ answer: "failed", delay: 0 }, async (page) => {
    await focusOn(page, "Oak shelf");
    await page.keyboard.press("Enter");
    await page.clock.runFor(400);
    const failed = "Not approved: The order has no address. Try again: Oak shelf";
    expect(await focused(page)).toBe(failed);
    expect(await said(page)).toContain(failed);
    const print = row(page, "Ash bench").locator("td[data-actions]").last().locator(".k2-act").nth(1);
    expect(
      await print.evaluate((part) => ["aria-label", "aria-disabled", "aria-description"].map((name) => part.getAttribute(name))),
    ).toEqual(["Print: Ash bench", "true", "There is no label yet"]);
    await print.focus();
    await page.keyboard.press("Enter");
    expect(await log(page)).toEqual(["approve o1"]);
  }));

/**
 * Waits for what a person sees: the view stands where the scroll ends, and an action stands under the pointer. A click
 * while the rows still move may begin on one row and end on another, which no browser counts. Returns the action's name.
 */
const arrived = async (page: Page, { x, y }: Point, to: number | "end") => {
  await page.waitForFunction((to) => {
    const { scrollTop, scrollHeight, clientHeight } = document.querySelector(".k2-table-scroll")!;
    return Math.abs(scrollTop - (to === "end" ? scrollHeight - clientHeight : to)) < 1;
  }, to);
  await page.clock.runFor(100);
  const name = await page.waitForFunction(([x, y]) => document.elementFromPoint(x, y)?.closest(".k2-act")?.getAttribute("aria-label"), [
    x,
    y,
  ] as const);
  return (await name.jsonValue())!;
};

test("a long list keeps the state with its row, and the row that was scrolled there takes a click", () =>
  within({ scene: "long", count: 2000, delay: 900 }, async (page) => {
    const at = await place(page, "Oak shelf");
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y);
    // the row that has the focus stays drawn; without it the row leaves the page as any other
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.mouse.wheel(0, 8000);
    expect(await arrived(page, at, 8000)).toBe("Approve: Oak shelf 201");
    expect(await page.locator('[aria-label="Approving…: Oak shelf"]').count()).toBe(0);
    await page.clock.runFor(301);
    await page.mouse.click(at.x, at.y);
    expect(await log(page)).toEqual(["approve o1", "approve o201"]);
    await page.clock.runFor(1000);
    await page.mouse.wheel(0, -9000);
    await arrived(page, at, 0);
    expect(await words(page, "Oak shelf")).toContain("Approved, 14:20");
    expect(await words(page, "Walnut table")).toContain("Approve");
  }));

// A row that the person scrolled under the pointer takes a click after 0.3 s, however short ago the last press was and
// also when its answer arrives on the way. A click before that does nothing.
for (const delay of [50, 900]) {
  test(`after a small turn of the wheel the next row takes a click after 0.3 s, with an answer after ${delay} ms`, () =>
    within({ scene: "long", count: 2000, delay }, async (page) => {
      const at = await place(page, "Oak shelf");
      await page.mouse.move(at.x, at.y);
      await page.mouse.click(at.x, at.y);
      await page.mouse.wheel(0, 120);
      expect(await arrived(page, at, 120)).toBe("Approve: Maple chair");
      await settled(page);
      await page.clock.runFor(301);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", "approve o4"]);
      await page.mouse.wheel(0, 123);
      expect(await arrived(page, at, 243)).toBe("Approve: Cedar box");
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", "approve o4"]);
      await page.clock.runFor(301);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", "approve o4", "approve o7"]);
    }));

  // A browser scrolls in steps, and one of them may leave the pointer on the line between two rows, over no action.
  test(`a scroll that stops between two rows on its way changes no rest, with an answer after ${delay} ms`, () =>
    within({ scene: "long", count: 2000, delay }, async (page) => {
      const at = await place(page, "Oak shelf");
      const { y, height } = (await row(page, "Oak shelf").boundingBox())!;
      const line = Math.round(y + height) - 1 - at.y;
      const stop = async () => {
        await scrollList(page, line);
        await settled(page);
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".k2-act") === null, at)).toBe(true);
      };
      await page.mouse.move(at.x, at.y);
      await page.mouse.click(at.x, at.y);
      await stop();
      await scrollList(page, 120 - line);
      expect(await arrived(page, at, 120)).toBe("Approve: Maple chair");
      await settled(page);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1"]);
      await page.clock.runFor(301);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", "approve o4"]);
      // back on the row that was pressed the place rests as long as after any click
      await stop();
      await scrollList(page, -line);
      await settled(page);
      await page.clock.runFor(700);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", "approve o4"]);
    }));

  test(`after a key that scrolls the next row takes a click after 0.3 s, with an answer after ${delay} ms`, () =>
    within({ scene: "long", count: 40, delay }, async (page) => {
      const at = await place(page, "Oak shelf");
      await page.mouse.move(at.x, at.y);
      await page.mouse.click(at.x, at.y);
      // WebKit gives a pressed button no focus, and a key goes to what has it
      await cell(page, "Oak shelf").locator(".k2-act").first().focus();
      await page.keyboard.press("End");
      expect(await arrived(page, at, "end")).toStartWith("Approve: ");
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1"]);
      await page.clock.runFor(301);
      await page.mouse.click(at.x, at.y);
      expect(await log(page)).toEqual(["approve o1", expect.stringMatching(/^approve o\d\d$/)]);
    }));

  // only Chromium lets a test move a finger
  test.skipIf(process.env.TEST_BROWSER === "webkit")(
    `after a finger moved the list the next row takes a tap at once, with an answer after ${delay} ms`,
    () =>
      within(
        { scene: "long", count: 2000, delay },
        async (page) => {
          const at = await place(page, "Oak shelf");
          await page.touchscreen.tap(at.x, at.y);
          // From the action itself up over some rows. The browser takes the finger over before it leaves the cell, so the page
          // hears of no move out of it.
          const finger = await page.context().newCDPSession(page);
          await finger.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
          for (let step = 1; step <= 8; step += 1) {
            await finger.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: at.y - step * 18 }] });
            await settled(page);
          }
          await finger.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await settled(page);
          await page.clock.runFor(100);
          await settled(page);
          expect(await page.evaluate(() => document.querySelector(".k2-table-scroll")!.scrollTop)).toBeGreaterThan(100);
          await page.touchscreen.tap(at.x, at.y);
          expect(await log(page)).toEqual(["approve o1", expect.stringMatching(/^approve o\d+$/)]);
        },
        { width: 1180, touch: true },
      ),
  );
}
