import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Part } from "../../test/v2-lookup-late.client";

// The keys of a Combobox, a Lookup and a searching Select while their list still answers an earlier text (`enter` in
// lookup-search.ts, test/v2-lookup-late.client.tsx): Enter chooses nothing then, it asks for the typed text at once, and
// the next Enter chooses. A Combobox that takes any text takes the typed one. What counts is what the application gets.
// The page's time moves only when a test says so, so each key and each answer comes at an exact moment.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-lookup-late.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const PARTS: readonly Part[] = ["custom", "only", "lookup", "one", "select", "several"];
/** The fields that ask for the typed text; `custom` takes it. */
const ASKING = PARTS.filter((part) => part !== "custom");
const isLookup = (part: Part) => part === "lookup" || part === "one";
/** The pause after the last key, and how long a load runs before its placeholders show (`lookupTiming`). */
const PAUSE = 200;
const PLACEHOLDER = 150;

const withPage = async (part: Part, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width === 390 });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.route("https://late.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.goto(`https://late.test/#part=${part}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.clock.pauseAt(new Date("2026-03-02T09:01:00Z"));
    await page.clock.runFor(1000);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const input = (page: Page) => page.locator('input[role="combobox"], input[type="search"]');
const row = (page: Page, name: string) => page.getByRole("option", { name, exact: true });
const rows = (page: Page) => page.getByRole("option").allTextContents();
const press = (page: Page, key: string) => page.keyboard.press(key);
const pass = (page: Page, ms: number) => page.clock.runFor(ms);
const seen = (page: Page) =>
  page.evaluate(() => ({
    asked: window.__late.loads.map(({ query }) => query),
    changes: [...window.__late.changes],
    sent: window.__late.sent,
    closed: window.__late.closed,
  }));
/** What was chosen, in the order it was, without the typed text of a Combobox. */
const chosen = async (page: Page) =>
  (await seen(page)).changes.flatMap((change) => {
    const [, item] = change.split("|");
    return item === undefined ? [change] : item ? [item] : [];
  });
/** The search for this text ends. */
const end = async (page: Page, query: string, how: "answer" | "fail" = "answer") => {
  await page.evaluate(([text, way]) => window.__late.loads.findLast((load) => load.query === text)![way](), [query, how] as const);
  await pass(page, 20);
};
/**
 * The list answers "ma", with Alma Berg first, who does not fit "mar", and the first row is the one that Enter would take.
 * From here on a search answers after `waits`, or when the test says so.
 */
const start = async (page: Page, part: Part, waits: readonly (number | "fail")[] = []) => {
  if (!isLookup(part)) await press(page, "Escape");
  await input(page).fill("");
  await pass(page, 1000);
  await page.evaluate(() => {
    window.__late.reset();
    window.__late.waits = [0];
  });
  await input(page).focus();
  await page.keyboard.type("ma");
  await pass(page, 1000);
  expect((await rows(page))[0]).toBe("Alma Berg");
  if (part === "custom" || part === "only") await press(page, "ArrowDown");
  await page.evaluate((next) => {
    Object.assign(window.__late, { loads: [], waits: [...next], changes: [] });
  }, waits);
};
const busy = (page: Page) => page.getByRole("listbox").getAttribute("aria-busy");
/** Types on, and from the first key on the list says that it does not answer the text yet. */
const letters = async (page: Page, text: string) => {
  await page.keyboard.type(text);
  expect(await busy(page)).toBe("true");
};
/** The same, and in a Lookup the arrow down follows, because its Enter chooses only from the list. */
const type = async (page: Page, part: Part, text: string) => {
  await letters(page, text);
  if (isLookup(part)) await press(page, "ArrowDown");
};

for (const width of [1440, 390])
  for (const part of PARTS)
    test(`${part}, ${width} px: Enter never takes a row for the earlier text, however late the answer comes`, async () => {
      await withPage(part, width, async (page) => {
        for (const wait of [0, 100, 400, 2000])
          for (const pause of [0, 190, 210, 340]) {
            const at = `${wait} ms, Enter after ${pause} ms`;
            await start(page, part, [wait]);
            await type(page, part, "r");
            // the arrow down of a Lookup asks at once as well
            const asks = isLookup(part) ? 0 : PAUSE;
            await pass(page, pause);
            const answered = pause >= asks + wait;
            const before = await page.evaluate(() => performance.now());
            await press(page, "Enter");
            const first = await seen(page);
            expect({ at, sent: first.sent, closed: first.closed }).toEqual({ at, sent: 0, closed: 0 });
            // Alma Berg had the mark and is gone, so a Combobox has none; the others mark the first match
            const taken = part === "custom" || part === "only" ? [] : ["Mara Brandt"];
            expect({ at, chosen: await chosen(page) }).toEqual({ at, chosen: answered ? taken : [] });
            if (part === "custom") {
              // the typed text is the value, with one Enter: the list closes, and nothing comes later
              expect({ at, changes: first.changes, rows: await rows(page) }).toEqual({ at, changes: ["mar|"], rows: [] });
              await pass(page, 3000);
              expect({ at, value: await input(page).inputValue(), rows: await rows(page), ...(await seen(page)) }).toEqual({
                at,
                value: "mar",
                rows: [],
                asked: first.asked,
                changes: ["mar|"],
                sent: 0,
                closed: 0,
              });
              continue;
            }
            expect({ at, asked: first.asked }).toEqual({ at, asked: ["mar"] });
            // without the rest of the pause
            if (pause < asks) expect(await page.evaluate(() => window.__late.loads[0]!.at)).toBeCloseTo(before, -1);
            if (answered) continue;
            await pass(page, 3000);
            // the answer chooses nothing by itself
            expect({ at, chosen: await chosen(page), rows: await rows(page), asked: (await seen(page)).asked }).toEqual({
              at,
              chosen: [],
              rows: ["Mara Brandt", "Marc Ebert", "Marta Falk", "Martin Haas"],
              asked: ["mar"],
            });
            if (part === "only") await press(page, "ArrowDown");
            await press(page, "Enter");
            expect({ at, chosen: await chosen(page), sent: (await seen(page)).sent }).toEqual({ at, chosen: ["Mara Brandt"], sent: 0 });
          }
      });
    }, 60_000);

for (const width of [1440, 390])
  for (const part of PARTS)
    test(`${part}, ${width} px: a name typed by heart with Enter at the end, at ten speeds, while the answers come in the wrong order`, async () => {
      await withPage(part, width, async (page) => {
        for (const speed of [0, 30, 60, 90, 120, 160, 210, 260, 350, 500]) {
          // the first searches answer last
          await start(page, part, [900, 700, 300, 40]);
          for (const letter of "rtin") {
            await letters(page, letter);
            await pass(page, speed);
          }
          if (isLookup(part)) await press(page, "ArrowDown");
          await press(page, "Enter");
          expect({ speed, chosen: (await chosen(page)).filter((name) => name !== "Martin Haas") }).toEqual({ speed, chosen: [] });
          await pass(page, 3000);
          if (part === "custom") expect({ speed, changes: (await seen(page)).changes.at(-1) }).toEqual({ speed, changes: "martin|" });
          else {
            expect({ speed, rows: await rows(page) }).toEqual({
              speed,
              rows: (await chosen(page)).length && !isLookup(part) ? [] : ["Martin Haas"],
            });
            if (!(await chosen(page)).length) {
              if (part === "only") await press(page, "ArrowDown");
              await press(page, "Enter");
            }
            expect({ speed, chosen: await chosen(page) }).toEqual({ speed, chosen: ["Martin Haas"] });
          }
          const { sent, closed } = await seen(page);
          expect({ speed, sent, closed }).toEqual({ speed, sent: 0, closed: 0 });
        }
      });
    }, 60_000);

for (const part of ASKING)
  test(`${part}: Enter before an answer asks once, and the Enter after it chooses`, async () => {
    await withPage(part, 1440, async (page) => {
      await start(page, part);
      await type(page, part, "r");
      for (let turn = 0; turn < 4; turn += 1) {
        await press(page, "Enter");
        await pass(page, 60);
      }
      // the server never answers: nothing is chosen, and the text stays
      await pass(page, 60_000);
      await press(page, "Enter");
      expect(await seen(page)).toEqual({ asked: ["mar"], changes: part === "only" ? ["mar|"] : [], sent: 0, closed: 0 });
      expect(await input(page).inputValue()).toBe("mar");
      // it answers between two presses
      await end(page, "mar");
      if (part === "only") await press(page, "ArrowDown");
      await press(page, "Enter");
      expect(await chosen(page)).toEqual(["Mara Brandt"]);
    });
  }, 30_000);

for (const part of ASKING)
  test(`${part}: an answer for a text that is gone changes nothing`, async () => {
    await withPage(part, 1440, async (page) => {
      await start(page, part);
      await letters(page, "r");
      await pass(page, PAUSE);
      await type(page, part, "t");
      await press(page, "Enter");
      expect((await seen(page)).asked).toEqual(["mar", "mart"]);
      await end(page, "mar");
      await press(page, "Enter");
      expect(await chosen(page)).toEqual([]);
      await end(page, "mart");
      expect(await rows(page)).toEqual(["Marta Falk", "Martin Haas"]);
      if (part === "only") await press(page, "ArrowDown");
      await press(page, "Enter");
      expect(await chosen(page)).toEqual(["Marta Falk"]);
    });
  }, 30_000);

for (const part of PARTS)
  test(`${part}: Enter after a failed search asks again, and a Combobox for any text takes the typed one`, async () => {
    await withPage(part, 1440, async (page) => {
      await start(page, part, ["fail"]);
      await type(page, part, "r");
      await pass(page, 1000);
      expect(await page.locator('[data-k2-part="Failed"], .k2-select-retry').count()).toBe(1);
      await input(page).focus();
      await press(page, "Enter");
      if (part === "custom") {
        expect(await seen(page)).toEqual({ asked: ["mar"], changes: ["mar|"], sent: 0, closed: 0 });
        expect(await page.getByRole("listbox").count()).toBe(0);
        return;
      }
      expect(await seen(page)).toEqual({ asked: ["mar", "mar"], changes: part === "only" ? ["mar|"] : [], sent: 0, closed: 0 });
      await end(page, "mar");
      if (part === "only" || isLookup(part)) await press(page, "ArrowDown");
      await press(page, "Enter");
      expect(await chosen(page)).toEqual(["Mara Brandt"]);
    });
  }, 30_000);

for (const part of PARTS)
  test(`${part}: Enter held down chooses nothing with the answer, and a key of an input method is no Enter`, async () => {
    await withPage(part, 1440, async (page) => {
      await start(page, part);
      await type(page, part, "r");
      const composed = await input(page).evaluate((element) => {
        const event = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      });
      expect(composed).toBe(false);
      // only the arrow down of a Lookup asked
      expect((await seen(page)).asked).toEqual(isLookup(part) ? ["mar"] : []);
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      if (part !== "custom") await end(page, "mar");
      for (let turn = 0; turn < 3; turn += 1) await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      expect({ chosen: await chosen(page), sent: (await seen(page)).sent }).toEqual({ chosen: [], sent: 0 });
    });
  }, 30_000);

test("only: a marked row that the answer holds as well keeps its mark, and a whole name is taken by the next Enter", async () => {
  await withPage("only", 1440, async (page) => {
    await start(page, "only");
    // Mara Brandt, who fits "mar" too
    await press(page, "ArrowDown");
    await letters(page, "r");
    await press(page, "Enter");
    expect(await chosen(page)).toEqual([]);
    await end(page, "mar");
    await press(page, "Enter");
    expect(await chosen(page)).toEqual(["Mara Brandt"]);
    await start(page, "only");
    await press(page, "Escape");
    await input(page).fill("Martin Haas");
    await press(page, "Enter");
    expect(await chosen(page)).toEqual([]);
    await end(page, "Martin Haas");
    await press(page, "Enter");
    expect(await chosen(page)).toEqual(["Martin Haas"]);
  });
}, 30_000);

test("custom: a typed name that stands in the list for an earlier text is the typed text, not that row", async () => {
  await withPage("custom", 1440, async (page) => {
    await start(page, "custom");
    await input(page).fill("Mara Brandt");
    expect(await busy(page)).toBe("true");
    await press(page, "Enter");
    await pass(page, 1000);
    expect(await seen(page)).toEqual({ asked: [], changes: ["Mara Brandt|"], sent: 0, closed: 0 });
  });
}, 30_000);

for (const part of ["lookup", "one"] as const)
  test(`${part}: no key chooses from the list for an earlier text, and the arrow down goes into the new one`, async () => {
    await withPage(part, 1440, async (page) => {
      for (const key of ["Enter", "Space", ...(part === "lookup" ? ["Shift+ArrowDown", "Shift+End", "ControlOrMeta+a"] : [])]) {
        await start(page, part);
        await letters(page, "r");
        await row(page, "Alma Berg").focus();
        await press(page, key);
        expect({ key, ...(await seen(page)) }).toEqual({ key, asked: ["mar"], changes: [], sent: 0, closed: 0 });
        await end(page, "mar");
        expect({ key, focus: await page.evaluate(() => document.activeElement?.textContent) }).toEqual({ key, focus: "Mara Brandt" });
      }
      // Space right after the arrow is no letter and chooses nobody; once the matches are there, it chooses
      await start(page, part);
      await type(page, part, "r");
      await press(page, "Space");
      expect(await input(page).inputValue()).toBe("mar");
      await end(page, "mar");
      expect(await chosen(page)).toEqual([]);
      await press(page, "Space");
      expect(await chosen(page)).toEqual(["Mara Brandt"]);
      // whoever types on after the arrow stays in the search
      await start(page, part);
      await type(page, part, "r");
      await letters(page, "t");
      await pass(page, PAUSE);
      await end(page, "mart");
      expect(await input(page).evaluate((element) => element === document.activeElement)).toBe(true);
      // so does whoever sees the search fail: the next Enter asks again
      await press(page, "ArrowDown");
      await input(page).focus();
      await type(page, part, "a");
      await end(page, "marta", "fail");
      expect(await input(page).evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await chosen(page)).toEqual([]);
    });
  }, 30_000);

for (const part of ["lookup", "one"] as const)
  test(`${part}: the focus stays in the search for whoever is back there before the answer to the arrow down`, async () => {
    await withPage(part, 1440, async (page) => {
      const places = { elsewhere: page.getByRole("button", { name: "Add" }), search: input(page) };
      for (const way of [["elsewhere", "search"], ["search"]] as const) {
        await start(page, part);
        await type(page, part, "r");
        for (const place of way) await places[place].click();
        await end(page, "mar");
        expect({ way, focused: await input(page).evaluate((element) => element === document.activeElement) }).toEqual({
          way,
          focused: true,
        });
        await press(page, "End");
        await letters(page, "tin");
        await press(page, "Enter");
        expect({ way, text: await input(page).inputValue(), ...(await seen(page)) }).toEqual({
          way,
          text: "martin",
          asked: ["mar", "martin"],
          changes: [],
          sent: 0,
          closed: 0,
        });
      }
      // whoever leaves the search stays where they went
      await start(page, part);
      await type(page, part, "r");
      await page.getByRole("button", { name: "Add" }).focus();
      await end(page, "mar");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Add");
    });
  }, 30_000);

/** The person switches to another window for five seconds: the browser takes the focus from the field and gives it back. */
const away = async (page: Page) => {
  await input(page).evaluate((element) => {
    document.hasFocus = () => false;
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
  });
  await pass(page, 5000);
  await input(page).evaluate((element) => {
    document.hasFocus = () => true;
    element.dispatchEvent(new FocusEvent("focusin", { bubbles: true, relatedTarget: null }));
  });
};

for (const part of PARTS)
  test(`${part}: another window during a search leaves no list that is busy for ever, and Enter asks for no text that is gone`, async () => {
    for (const pause of [50, PAUSE + 100])
      await withPage(part, 1440, async (page) => {
        await start(page, part);
        await letters(page, "r");
        await pass(page, pause);
        await away(page);
        const { asked } = await seen(page);
        for (const query of new Set(asked)) await end(page, query);
        expect({ pause, busy: await page.locator('[role="listbox"][aria-busy="true"]').count() }).toEqual({ pause, busy: 0 });
        if (part !== "only") {
          expect({ pause, text: await input(page).inputValue(), asked }).toEqual({ pause, text: "mar", asked: ["mar"] });
          return;
        }
        // the text went back to the last one taken, so nothing on screen is a match for it
        expect({ pause, text: await input(page).inputValue(), rows: await rows(page) }).toEqual({ pause, text: "", rows: [] });
        await press(page, "Enter");
        await press(page, "ArrowDown");
        await press(page, "Enter");
        await pass(page, 1000);
        expect({ pause, asked: (await seen(page)).asked, chosen: await chosen(page) }).toEqual({ pause, asked, chosen: [] });
        // typing goes on as before
        await letters(page, "mar");
        await press(page, "Enter");
        await end(page, "mar");
        await press(page, "ArrowDown");
        await press(page, "Enter");
        expect({ pause, chosen: await chosen(page) }).toEqual({ pause, chosen: ["Mara Brandt"] });
      });
  }, 30_000);

for (const way of ["Escape", "leave"] as const)
  test(`only: after a failed search and ${way === "Escape" ? "Escape" : "a way out of the field"}, the list opens for the text that is back`, async () => {
    await withPage("only", 1440, async (page) => {
      await start(page, "only");
      await input(page).fill("Norma Kern");
      await press(page, "Enter");
      await end(page, "Norma Kern");
      await press(page, "Enter");
      expect(await chosen(page)).toEqual(["Norma Kern"]);
      await input(page).fill("mar");
      expect(await busy(page)).toBe("true");
      await pass(page, PAUSE);
      await end(page, "mar", "fail");
      if (way === "Escape") {
        await press(page, "Escape");
        await press(page, "Escape");
      } else {
        await page.getByRole("button", { name: "Add" }).focus();
        await input(page).focus();
      }
      expect(await input(page).inputValue()).toBe("Norma Kern");
      await press(page, "ArrowDown");
      await press(page, "Enter");
      expect((await seen(page)).asked).toEqual(["Norma Kern", "mar", "Norma Kern"]);
      await end(page, "Norma Kern");
      expect(await rows(page)).toEqual(["Norma Kern"]);
    });
  }, 30_000);

test("only: Enter asks for the text in the field, also when the application changed it", async () => {
  await withPage("only", 1440, async (page) => {
    for (const how of ["waiting", "failed"] as const) {
      await start(page, "only");
      await letters(page, "r");
      if (how === "failed") {
        await pass(page, PAUSE);
        await end(page, "mar", "fail");
      }
      await page.evaluate(() => window.__late.put("Otto Lang"));
      await press(page, "Enter");
      expect({ how, asked: (await seen(page)).asked.at(-1), chosen: await chosen(page) }).toEqual({ how, asked: "Otto Lang", chosen: [] });
      await page.evaluate(() => window.__late.put(""));
      await end(page, "Otto Lang", "fail");
      const { asked } = await seen(page);
      // an empty field has nothing to search for
      await press(page, "Enter");
      expect({ how, asked: (await seen(page)).asked, rows: await rows(page) }).toEqual({ how, asked, rows: [] });
    }
  });
}, 30_000);

for (const width of [1440, 390])
  for (const part of PARTS)
    test(`${part}, ${width} px: a press on a row takes this row, also while the search waits and loads`, async () => {
      await withPage(part, width, async (page) => {
        for (const pause of [0, 100, PAUSE + 100]) {
          await start(page, part);
          await letters(page, "r");
          await pass(page, pause);
          await settled(page);
          const { x, y, width: wide, height } = (await row(page, "Alma Berg").boundingBox())!;
          const at = [x + wide / 2, y + height / 2] as const;
          if (width === 390) await page.touchscreen.tap(...at);
          else await page.mouse.click(...at);
          await pass(page, 1000);
          expect({ pause, chosen: await chosen(page) }).toEqual({ pause, chosen: ["Alma Berg"] });
        }
      });
    }, 30_000);

/** What a person sees of the field and its rows: where each stands and each of its colors. */
const picture = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.k2-lookup, .k2-input, [role="listbox"], [role="listbox"] *')].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const { color, backgroundColor, borderColor, boxShadow, opacity, visibility, cursor } = getComputedStyle(element);
      return [element.className, x, y, width, height, color, backgroundColor, borderColor, boxShadow, opacity, visibility, cursor].join(
        " ",
      );
    }),
  );

for (const width of [1440, 390])
  for (const part of PARTS)
    test(`${part}, ${width} px: the list is busy from the first key until its answer, and nothing on screen changes`, async () => {
      await withPage(part, width, async (page) => {
        for (const how of ["answer", "fail"] as const) {
          await start(page, part);
          await settled(page);
          const before = await picture(page);
          expect(await busy(page)).toBeNull();
          await letters(page, "r");
          for (let ms = 0; ms < PAUSE + PLACEHOLDER; ms += 50) {
            expect({ ms, busy: await busy(page) }).toEqual({ ms, busy: "true" });
            await settled(page);
            expect(await picture(page)).toEqual(before);
            await pass(page, 50);
          }
          // the placeholders keep their moment
          await pass(page, 10);
          expect(await page.locator(".k2-lookup-skel[data-shown]").count()).toBe(1);
          if (!isLookup(part)) expect(await busy(page)).toBe("true");
          await end(page, "mar", how);
          expect(await page.locator('.k2-lookup [aria-busy="true"], [role="listbox"][aria-busy="true"]').count()).toBe(0);
        }
        // after typing a screen reader hears that the list loads, and then how many match
        await start(page, part);
        await letters(page, "r");
        await pass(page, 700);
        const said = () => page.evaluate(() => [...document.querySelectorAll("[aria-live]")].map((region) => region.textContent).join(" "));
        expect(await said()).toContain("Loading");
        await end(page, "mar");
        await pass(page, 700);
        expect(await said()).toContain("4 results");
      });
    }, 30_000);
