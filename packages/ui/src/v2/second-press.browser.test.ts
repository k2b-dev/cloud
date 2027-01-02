import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, CDPSession, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Part } from "../../test/v2-second-press.client";

// One double click or double tap has the effect of one press in every field that searches while a person types
// (behavior/presses.ts, test/v2-second-press.client.tsx): it takes the row that was pressed, or takes out the chip whose
// cross was pressed, and nobody else. A press on another row counts at once.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const onest = readFileSync(resolve(import.meta.dir, "../../dist/onest.css"), "utf8").replace(
  /url\((["']?)(\.\/[^"')]+)\1\)/g,
  (_, _quote: string, file: string) =>
    `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
);
const fonts = `${onest}\n${inlineIconSheet()}`;
const shots = process.env.UI_FEATURE_SHOTS;
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-second-press.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Point = { x: number; y: number };
type Options = {
  part: Part;
  width?: number;
  /** A finger presses instead of a mouse, as in every narrow window. */
  touch?: boolean;
  /** A pen presses, which only Chromium can play. */
  pen?: boolean;
  chosen?: readonly string[];
  /** The people whom nobody can choose. */
  away?: readonly string[];
  dialog?: boolean;
  long?: boolean;
  /** A `Lookup` stands below the field. */
  lookup?: boolean;
  dark?: boolean;
  height?: number;
};
/** The pages on which a finger presses. */
const fingers = new WeakSet<Page>();
/** The pages on which a pen presses. */
const pens = new WeakMap<Page, CDPSession>();
const withPage = async (
  { part, width = 1440, touch = width === 390, pen, chosen = [], away = [], dialog, long, lookup, dark, height = 900 }: Options,
  run: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch });
  if (touch) fingers.add(page);
  if (pen) pens.set(page, await page.context().newCDPSession(page));
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.route("https://press.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(
      `https://press.test/#part=${part}&chosen=${encodeURIComponent(chosen.join(","))}&away=${encodeURIComponent(away.join(","))}${dialog ? "&dialog" : ""}${long ? "&long" : ""}${lookup ? "&lookup" : ""}`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the behaviour of a field that searches takes over once the browser is idle
    if (part === "select" || part === "closing" || part === "options")
      await page.waitForFunction(() => document.querySelector("[data-search-select] input[id^=ui-sdk]"));
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${browserName}-${name}.png`) });
};

const chosen = (page: Page) => page.evaluate(() => [...window.__chosen]);
const names = (page: Page) =>
  page
    .getByRole("option")
    // the name alone, without the second line that stands in it
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...(row.querySelector(".k2-mi-label, .k2-opt-label")?.childNodes ?? [])]
          .flatMap((node) => (node instanceof Text ? node.data : []))
          .join("")
          .trim(),
      ),
    );
const row = (page: Page, name: string) => page.getByRole("option").filter({ hasText: name });
const input = (page: Page) =>
  page.locator(".k2-picker input, [data-k2-part=Select] input, .k2-lookup-search > input, [data-tags] input").first();
/** The page's clock moves on, and nothing else happens. */
const pass = (page: Page, ms: number) =>
  page.evaluate((by) => {
    window.__clock += by;
  }, ms);
/** The same with real time, in which an answer can come. */
const wait = async (page: Page, ms: number) => {
  if (!ms) return;
  await pass(page, ms);
  await page.waitForTimeout(ms);
};
/** Longer than a second press can belong to the first one. */
const LATER = 560;
/** The person pauses until the next press is one of its own. Chromium counts the taps of a finger by its own clock. */
const later = (page: Page) => (fingers.has(page) ? wait(page, LATER) : pass(page, LATER));
/** As long as the fastest person needs to see a new row and press it. */
const READ = 240;
/** A press at this point; `count` is what the browser of a real mouse says for the second one of a double click: 2. */
const press = async (page: Page, { x, y }: Point, count = 1) => {
  if (fingers.has(page)) return page.touchscreen.tap(x, y);
  const pen = pens.get(page);
  if (pen) {
    for (const [type, buttons] of [
      ["mouseMoved", 0],
      ["mousePressed", 1],
      ["mouseReleased", 0],
    ] as const)
      await pen.send("Input.dispatchMouseEvent", {
        x,
        y,
        type,
        buttons,
        pointerType: "pen",
        ...(type === "mouseMoved" ? {} : { button: "left", clickCount: count }),
      });
    return;
  }
  await page.mouse.move(x, y);
  await page.mouse.down({ clickCount: count });
  await page.mouse.up({ clickCount: count });
};
const middle = async (target: Locator): Promise<Point> => {
  const { x, y, width, height } = (await target.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};
/** Opens the list with its first page. */
const enter = async (page: Page, part: Part) => {
  if (part === "picker") await page.getByRole("button", { name: /Team/ }).click();
  else if (part === "eight") await page.locator("[data-k2-part=Select]").click();
  else if (part !== "lookup" && part !== "one") await input(page).click();
  if (part !== "closing") await page.getByRole("option").first().waitFor();
  await settled(page);
};
/** Types this text and waits until the list holds its matches and nothing else. */
const search = async (page: Page, text: string) => {
  await input(page).fill(text);
  await page.waitForFunction((words) => {
    const rows = [...document.querySelectorAll('[role="option"]:not([aria-selected="true"])')];
    return rows.length > 0 && rows.every((row) => row.textContent?.toLowerCase().includes(words));
  }, text);
  await settled(page);
  await pass(page, READ);
};

/** Lets the page have every answer it asked for, the newest first, each twice. */
const giveAll = async (page: Page) => {
  await page.evaluate(() => {
    for (const { give } of window.__pressAnswers.toReversed()) {
      give();
      give();
    }
  });
  await settled(page);
};
/** Types without touching the list, and waits until the page asks for it. */
const ask = async (page: Page, text: string) => {
  await input(page).fill(text);
  await page.waitForFunction((words) => window.__pressAnswers.some(({ query }) => query === words), text);
};

const MANY = ["select", "options", "picker", "lookup", "tags"] as const satisfies Part[];
const SEARCHING = [...MANY, "closing", "one"] as const satisfies Part[];
const WIDTHS = [1440, 390];

/** Double clicks on a row, each time with another pause, while every answer takes this long. */
const doubleClicks = (part: Part, width: number, answer: number) =>
  withPage({ part, width }, async (page) => {
    await enter(page, part);
    let expected: string[] = [];
    for (const [turn, gap] of [0, 80, 150, 300].entries()) {
      await page.evaluate(() => {
        window.__ms = 0;
      });
      await search(page, ["ada", "ben", "clara", "dario"][turn]!);
      // the first of the matches and a later one: the list gets shorter or longer under both
      const name = (await names(page)).filter((each) => !expected.includes(each))[turn % 2 ? 0 : 2]!;
      const at = await middle(row(page, name));
      await page.evaluate((ms) => {
        window.__ms = ms;
      }, answer);
      await press(page, at);
      await wait(page, gap);
      await press(page, at, 2);
      await later(page);
      expected = part === "one" ? [name] : [...expected, name];
      expect({ answer, gap, chosen: await chosen(page) }).toEqual({ answer, gap, chosen: expected });
      await wait(page, answer);
    }
  });

for (const width of WIDTHS)
  for (const part of SEARCHING)
    test(`${part}, ${width} px: the second press of a double click takes no other row`, async () => {
      // answers at once, soon and late, each on a page of its own
      await Promise.all([0, 80, 600].map((answer) => doubleClicks(part, width, answer)));
    }, 60_000);

for (const width of WIDTHS)
  for (const part of [...MANY, "one"] as const)
    test(`${part}, ${width} px: a double click in the first page takes its row once, and a later press takes it out`, async () => {
      await withPage({ part, width }, async (page) => {
        await enter(page, part);
        for (const [turn, gap] of [0, 80, 150, 300].entries()) {
          const name = (await names(page))[turn + 1]!;
          const at = await middle(row(page, name));
          await press(page, at);
          await wait(page, gap);
          await press(page, at, 2);
          await later(page);
          expect({ gap, last: (await chosen(page)).at(-1) }).toEqual({ gap, last: name });
          expect(await chosen(page)).toHaveLength(part === "one" ? 1 : turn + 1);
        }
        if (part === "one") return;
        const last = (await chosen(page)).at(-1)!;
        await settled(page);
        await press(page, await middle(row(page, last)));
        expect(await chosen(page)).not.toContain(last);
      });
    }, 30_000);

for (const width of WIDTHS)
  for (const part of MANY)
    test(`${part}, ${width} px: a quick press on the next row takes that row, also when the field grew by a line`, async () => {
      await Promise.all(
        [0, 80, 150].map((gap) =>
          // the second name takes a new line in a narrow field, and with it the list would move
          withPage({ part, width, chosen: ["Jonas Falk"] }, async (page) => {
            await enter(page, part);
            const next = (await names(page)).filter((name) => name !== "Jonas Falk").slice(0, 3);
            const places: Point[] = [];
            for (const name of next) places.push(await middle(row(page, name)));
            for (const at of places) {
              await press(page, at);
              await wait(page, gap);
            }
            await later(page);
            expect({ gap, chosen: await chosen(page) }).toEqual({ gap, chosen: ["Jonas Falk", ...next] });
          }),
        ),
      );
    }, 30_000);

for (const width of WIDTHS)
  for (const part of ["select", "picker"] as const)
    test(`${part}, ${width} px: the rows of a search stay until the first page is there again, so two of them are taken at once`, async () => {
      await withPage({ part, width }, async (page) => {
        await enter(page, part);
        await search(page, "clara");
        const [first, second] = [await middle(row(page, "Clara Albers")), await middle(row(page, "Clara Brandt"))];
        const place = () => page.locator(part === "picker" ? ".k2-picker" : "[data-k2-part='Select.list']").boundingBox();
        const { height } = (await place())!;
        await page.evaluate(() => {
          window.__hold = true;
        });
        await press(page, first);
        await wait(page, 300);
        await settled(page);
        expect((await place())!.height).toBeGreaterThanOrEqual(height);
        expect(await names(page)).toContain("Clara Conrad");
        await press(page, second);
        expect(await chosen(page)).toEqual(["Clara Albers", "Clara Brandt"]);
        await giveAll(page);
        await row(page, "Ada Albers").waitFor();
        expect(await input(page).inputValue()).toBe("");
      });
    }, 30_000);

for (const width of WIDTHS)
  for (const part of ["select", "picker"] as const)
    test(`${part}, ${width} px: a press that an answer overtakes takes nobody whom the person did not see there`, async () => {
      await withPage({ part, width }, async (page) => {
        await enter(page, part);
        await search(page, "clara");
        const [first, second] = [await middle(row(page, "Clara Albers")), await middle(row(page, "Clara Brandt"))];
        await page.evaluate(() => {
          window.__hold = true;
          window.__pressAnswers = [];
        });
        await press(page, first);
        await page.waitForFunction(() => window.__pressAnswers.some(({ query }) => query === ""));
        await giveAll(page);
        expect(await names(page)).toContain("Ada Albers");
        await press(page, second);
        await pass(page, READ);
        expect(await chosen(page)).toEqual(["Clara Albers"]);
        // whom the person sees there now is chosen by the next press
        const name = (await names(page))[3]!;
        await settled(page);
        await press(page, await middle(row(page, name)));
        expect(await chosen(page)).toEqual(["Clara Albers", name]);
      });
    }, 30_000);

// Typing brings other rows as well. Where the row that stood there is gone, a person means the new one; where it only moved
// up, the press may have been on its way to it.
for (const width of WIDTHS)
  for (const part of ["select", "picker"] as const)
    test(`${part}, ${width} px: a press right after an answer takes the row that came for the text, and never one for another that moved`, async () => {
      for (const kept of [false, true])
        await withPage({ part, width }, async (page) => {
          await enter(page, part);
          await page.evaluate(() => {
            window.__hold = true;
          });
          const before = await names(page);
          const places: Point[] = [];
          for (const name of before) places.push(await middle(row(page, name)));
          await ask(page, "albers");
          await giveAll(page);
          const after = await names(page);
          const place = before.findIndex((name, index) => after[index] && after[index] !== name && after.includes(name) === kept);
          expect({ kept, before, after, found: place >= 0 }).toEqual({ kept, before, after, found: true });
          await press(page, places[place]!);
          expect({ kept, chosen: await chosen(page) }).toEqual({ kept, chosen: kept ? [] : [after[place]!] });
        });
    }, 30_000);

for (const width of WIDTHS)
  test(`lookup, ${width} px: a press right after an answer takes the result, also where a chosen person stood`, async () => {
    await withPage({ part: "lookup", width, chosen: ["Ada Albers"] }, async (page) => {
      await enter(page, "lookup");
      await page.evaluate(() => {
        window.__hold = true;
      });
      await ask(page, "ada");
      await giveAll(page);
      await pass(page, READ);
      const first = (await names(page))[1]!;
      await press(page, await middle(row(page, first)));
      await ask(page, "clara conrad");
      await giveAll(page);
      expect(await names(page)).toEqual(["Ada Albers", first, "Clara Conrad"]);
      await press(page, await middle(row(page, "Clara Conrad")));
      expect(await chosen(page)).toEqual(["Ada Albers", first, "Clara Conrad"]);
    });
  }, 30_000);

for (const width of WIDTHS)
  for (const part of ["select", "picker"] as const)
    test(`${part}, ${width} px: rows that come back when the text is emptied are taken at once`, async () => {
      await withPage({ part, width }, async (page) => {
        await enter(page, part);
        await search(page, "ada conrad");
        await page.evaluate(() => {
          window.__hold = true;
          window.__pressAnswers = [];
        });
        await ask(page, "");
        await giveAll(page);
        const next = (await names(page)).slice(0, 3);
        expect(next).toEqual(["Ada Albers", "Ada Brandt", "Ada Conrad"]);
        for (const name of next) await press(page, await middle(row(page, name)));
        expect(await chosen(page)).toEqual(next);
      });
    }, 30_000);

/** Numbers from 0 to 1 that are the same in every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
/**
 * The last field of a long form: its list stands above it. A `Lookup` has its list in the form itself, and a Picker opens
 * beside its button, which stands in the middle so that the rows have room.
 */
const atTheEnd = async (page: Page, part: Part) => {
  if (part === "picker") await page.getByRole("button", { name: /Team/ }).evaluate((field) => field.scrollIntoView({ block: "center" }));
  else await input(page).evaluate((field) => field.scrollIntoView({ block: "end" }));
  await enter(page, part);
  if (part === "lookup" || part === "one") await page.getByRole("option").nth(5).scrollIntoViewIfNeeded();
  await settled(page);
};

// The two sides of the rule in one table. A person presses five rows below each other, high, in the middle or low on each,
// slowly or quickly, and each press takes the row that stands there. Some of the presses are double ones, a few pixels
// aside, and the second one does nothing.
for (const width of WIDTHS)
  for (const touch of [false, true])
    for (const part of MANY)
      test(`${part}, ${width} px, ${touch ? "finger" : "mouse"}: five presses in a row take the five rows under them, and double ones no other`, async () => {
        await Promise.all(
          [false, true].flatMap((above) =>
            [[], ["Greta Falk", "Henri Falk"]].map((before, wide) =>
              withPage(
                { part, width, touch, chosen: before, ...(above ? { height: 760, dialog: true, long: true } : {}) },
                async (page) => {
                  if (above) await atTheEnd(page, part);
                  else await enter(page, part);
                  const random = seeded(MANY.indexOf(part) * 8 + (above ? 4 : 0) + wide * 2 + (touch ? 1 : 0) + width);
                  const next = (await names(page)).filter((name) => !before.includes(name)).slice(0, 5);
                  const done: string[] = [];
                  for (const name of next) {
                    const high = [0.2, 0.5, 0.8][Math.floor(random() * 3)]!;
                    const gap = 100 + Math.floor(random() * 600);
                    const again = random() < 0.4 ? Math.floor(random() * 300) : undefined;
                    const box = (await row(page, name).boundingBox())!;
                    const at = { x: box.x + box.width / 2, y: box.y + box.height * high };
                    await press(page, at);
                    done.push(name);
                    if (again !== undefined) {
                      await page.waitForTimeout(again);
                      await pass(page, again);
                      await press(page, { x: at.x + 3, y: at.y + (high > 0.5 ? -3 : 3) }, 2);
                    }
                    const how = { above, before, name, high, gap, again };
                    expect({ ...how, chosen: (await chosen(page)).slice(before.length) }).toEqual({ ...how, chosen: done });
                    // what moves in this time moved right after the press
                    await page.waitForTimeout(gap);
                    await settled(page);
                    await pass(page, gap);
                  }
                },
              ),
            ),
          ),
        );
      }, 60_000);

// The list stands above the last field of a form. A chip that takes a new line made the form scroll the field into view,
// the list went up with it, and the press on the place of the next row took the one below or nobody.
for (const width of WIDTHS)
  for (const part of ["select", "options", "tags"] as const)
    test(`${part}, ${width} px: a list above its field stands still while the field grows, so quick presses take their rows`, async () => {
      await Promise.all(
        [0, 120, 300].map((gap) =>
          withPage({ part, width, height: 760, dialog: true, long: true, chosen: ["Greta Falk", "Henri Falk"] }, async (page) => {
            await atTheEnd(page, part);
            const box = page.locator(".k2-dialog .k2-input").first();
            const before = (await box.boundingBox())!;
            const next = (await names(page)).slice(0, 5);
            const places: Point[] = [];
            for (const name of next) places.push(await middle(row(page, name)));
            expect(places[0]!.y).toBeLessThan(before.y);
            for (const at of places) {
              await press(page, at);
              await wait(page, gap);
              if (gap === 300) await settled(page);
            }
            await settled(page);
            const taken = (await chosen(page)).slice(2);
            // WebKit scrolls the form between two frames. A press that falls into that moment takes nobody.
            const every = browserName === "chromium" || gap === 300;
            expect({ gap, taken }).toEqual({ gap, taken: every ? next : next.filter((name) => taken.includes(name)) });
            expect(taken).toContain(next[0]!);
            expect((await box.boundingBox())!.height).toBeGreaterThan(before.height);
          }),
        ),
      );
    }, 30_000);

// Whatever else moves a list: nobody sees a row that just came, and a moment later the press is meant for it.
for (const width of WIDTHS)
  for (const part of SEARCHING.filter((each) => each !== "closing"))
    test(`${part}, ${width} px: a press on a list that something moved takes nobody whom the person did not see there`, async () => {
      await Promise.all(
        [0, 120, READ].map((gap) =>
          withPage({ part, width, height: 760, dialog: true, long: true }, async (page) => {
            await atTheEnd(page, part);
            const [first, second] = (await names(page)) as [string, string];
            const [one, two] = [await middle(row(page, first)), await middle(row(page, second))];
            const under = () =>
              page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="option"]')?.textContent ?? "", two);
            await press(page, one);
            await settled(page);
            await page.locator(".k2-dialog-body").evaluate((body) => body.scrollBy(0, 40));
            await settled(page);
            await pass(page, gap);
            const there = await under();
            await press(page, two);
            const last = (await chosen(page)).at(-1)!;
            const seen = gap === READ || there.includes(second);
            expect({ gap, there, last }).toEqual({ gap, there, last: seen ? expect.stringMatching(/./) : first });
            if (seen) expect(there).toContain(last);
          }),
        ),
      );
    }, 30_000);

// The rows of a list that nobody presses do not have to stay. So the arrows go on with the first one that is not taken.
for (const part of MANY)
  test(`${part}: the arrow down and Enter, five times, take five`, async () => {
    await withPage({ part }, async (page) => {
      await enter(page, part);
      const first = (await names(page)).slice(0, 6);
      if (part === "lookup") await input(page).focus();
      for (let turn = 1; turn <= 5; turn += 1) {
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(60);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(250);
      }
      // a Picker opens with its first row marked, so there the arrow starts at the second one
      expect(await chosen(page)).toEqual(part === "picker" ? first.slice(1) : first.slice(0, 5));
    });
  }, 30_000);

// The rows of a search stay until the first page is there. Enter changes only the row that has the ring, or nobody while
// the list still answers an earlier text.
for (const part of MANY)
  test(`${part}: while an answer comes late, Enter changes only the marked row`, async () => {
    await withPage({ part }, async (page) => {
      await enter(page, part);
      await search(page, "ada");
      if (part === "lookup") await input(page).focus();
      await page.evaluate(() => {
        window.__ms = 400;
      });
      for (let turn = 1; turn <= 5; turn += 1) {
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(60);
        const before = await chosen(page);
        const marked = await page.evaluate(
          () =>
            (document.querySelector(".k2-mi[data-highlighted]") ?? document.activeElement?.closest('[role="option"]'))?.textContent ?? "",
        );
        await page.keyboard.press("Enter");
        const after = await chosen(page);
        const changed = [...before.filter((name) => !after.includes(name)), ...after.filter((name) => !before.includes(name))];
        expect({ turn, marked, changed: changed.length }).toEqual({
          turn,
          marked,
          changed: changed.filter((name) => marked.includes(name)).length,
        });
        expect(changed.length).toBeLessThan(2);
        await page.waitForTimeout(250);
      }
      expect((await chosen(page)).length).toBeGreaterThan(0);
    });
  }, 30_000);

// The mouse marks nothing, but after a press the keys go on from the row that was pressed. Each line is what Enter changes
// after five times the arrow down, the arrow up, Home and End, by the initials: AC is Ada Conrad, + chosen, - taken out.
// These are the rows of `main` after a press with the mouse. Three differ there: a Picker began with the second row after
// a search, Lookup moved a chosen row to the top at once, and TagsInput had no row to take out.
const UNMOVED = "+AC +AE +AF +BA +BB -BA +BA -BA";
const FROM_THE_TOP = "+AA +AB +AC +AE +AF -AE";
const KEYS = {
  select: {
    first: "+AC +AE +AF +BA +BB -BA +AA +BC",
    search: `${FROM_THE_TOP} -AA +BC`,
    out: "+AC +AE +AF +BA +BB -BA +AA +BC",
    last: `${FROM_THE_TOP} -AA -BC`,
  },
  options: {
    first: "+AC +AE +AF +BA +BB -BA +AA +JF",
    search: `${FROM_THE_TOP} -AA +JF`,
    out: "+AC +AE +AF +BA +BB -BA +AA +JF",
    last: `${FROM_THE_TOP} -AA -JF`,
  },
  // Home and End move the caret in its search
  eight: { first: UNMOVED, search: "+CA +CB +CC +CE +CF -CE +CE -CE", out: UNMOVED, last: `${FROM_THE_TOP} +AE -AE` },
  picker: {
    first: "+AC +AE +AF +BA +BB -BA +AA +BC",
    search: `${FROM_THE_TOP} -AA +BC`,
    out: "+AC +AE +AF +BA +BB -BA +AA +BC",
    last: `${FROM_THE_TOP} -AA -BC`,
  },
  lookup: {
    first: "+AC +AE +AF +BA +BB -BA +AA +BC",
    search: "+CF +DF +EF +FF +GF -FF +AF +HF",
    out: "+AC +AE +AF +BA +BB -BA +AA +BC",
    last: `${FROM_THE_TOP} -AA -BC`,
  },
  // a taken entry leaves this list, so the keys start with the first one that is left
  tags: {
    first: "+AA +AC +AE +AF +BA +JF . .",
    search: "+AA +AB +AC +AE +AF +JF . .",
    out: "+AA +AB +AC +AE +AF +JF . .",
    last: "+AA +AB +AC +AE +AF +JE . .",
  },
} as const satisfies Partial<Record<Part, Record<"first" | "search" | "out" | "last", string>>>;
const initials = (name: string) => name.replace(/(\w)\w* (\w)\w*/, "$1$2");

for (const hand of browserName === "chromium" ? (["mouse", "finger", "pen"] as const) : (["mouse", "finger"] as const))
  for (const [part, scenes] of Object.entries(KEYS) as [keyof typeof KEYS, (typeof KEYS)[keyof typeof KEYS]][])
    test(`${part}, ${hand}: after a press the keys go on from the pressed row`, async () => {
      await Promise.all(
        (["first", "search", "out", "last"] as const).map((scene) =>
          withPage({ part, touch: hand === "finger", pen: hand === "pen" }, async (page) => {
            await enter(page, part);
            if (scene === "search") await search(page, "falk");
            const all = await names(page);
            const name = scene === "last" ? all.at(-1)! : all[1]!;
            await row(page, name).scrollIntoViewIfNeeded();
            await settled(page);
            await press(page, await middle(row(page, name)));
            if (scene === "out") {
              await later(page);
              await settled(page);
              await press(page, await middle(row(page, name)));
            }
            let before = await chosen(page);
            expect({ scene, before }).toEqual({ scene, before: scene === "out" ? [] : [name] });
            // the first page is there again
            await wait(page, 60);
            await settled(page);
            // nothing is marked, so Enter alone takes nobody; in Lookup the focus itself is on the pressed row
            if (part !== "lookup" && !(part === "eight" && scene === "search")) {
              await page.keyboard.press("Enter");
              expect({ scene, enter: await chosen(page) }).toEqual({ scene, enter: before });
            }
            const changes: string[] = [];
            for (const key of [...Array<string>(5).fill("ArrowDown"), "ArrowUp", "Home", "End"]) {
              await page.keyboard.press(key);
              await settled(page);
              await page.keyboard.press("Enter");
              await settled(page);
              const after = await chosen(page);
              changes.push(
                [
                  ...after.filter((each) => !before.includes(each)).map((each) => `+${initials(each)}`),
                  ...before.filter((each) => !after.includes(each)).map((each) => `-${initials(each)}`),
                ].join("") || ".",
              );
              before = after;
            }
            expect({ scene, changes: changes.join(" ") }).toEqual({ scene, changes: scenes[scene] });
          }),
        ),
      );
    }, 30_000);

// What every key does on every kind of row of a Lookup stands in lookup-keys.browser.test.ts, whose events come from the
// page. Here are a few of those lines with the real keys of a browser and a real press: then these are chosen, and the
// focus is there ("" is the search). "held" is the arrow down that repeats.
const REAL_KEYS = [
  [["Ben Conrad"], "Ben Brandt", "press ArrowDown Enter ArrowDown Enter ArrowDown Enter", "AA AB AC BB", "AC"],
  [["Ben Conrad"], "Ben Brandt", "press held Enter", "BA BB", "BA"],
  [["Ben Conrad"], "Ben Brandt", "press Shift+ArrowDown Shift+ArrowDown", "BB", "BB"],
  [["Ben Conrad"], "Ben Brandt", "press Control+ArrowDown", "BB", "AA"],
  [["Ben Brandt", "Ben Conrad"], "Ben Albers", "press ArrowDown Enter", "AA BA", "AA"],
  [["Ben Brandt", "Ben Conrad"], "Ben Conrad", "press ArrowDown Enter", "AA", "AA"],
  [["Ada Albers"], "Ada Brandt", "press ArrowUp", "AB", ""],
  [["Ada Conrad"], "Ada Brandt", "press ArrowDown Enter", "AB AE", "AE"],
  [[], "Ben Albers", "press Shift+ArrowDown Shift+ArrowDown Shift+ArrowDown Shift+ArrowUp", "BA BB", "BB"],
  [[], "Ben Conrad", "press ArrowDown Shift+ArrowDown", "AA AB BC", "AB"],
] as const;
for (const [away, from, keys, people, at] of REAL_KEYS)
  test(`lookup${away.length ? ` where nobody can choose ${away.map(initials).join(" ")}` : ""}, ${from}: ${keys}`, async () => {
    await withPage({ part: "lookup", away }, async (page) => {
      for (const key of keys.split(" ")) {
        if (key === "press") {
          await row(page, from).scrollIntoViewIfNeeded();
          await settled(page);
          await press(page, await middle(row(page, from)));
        } else if (key === "held") {
          for (let turn = 1; turn <= 10; turn += 1) await page.keyboard.down("ArrowDown");
          await page.keyboard.up("ArrowDown");
        } else await page.keyboard.press(key);
      }
      await settled(page);
      const focus = await page.evaluate(() => document.activeElement?.textContent ?? "");
      expect([(await chosen(page)).map(initials).sort().join(" "), initials(focus).slice(0, 2)]).toEqual([people, at]);
    });
  });

for (const part of ["picker", "tags"] as const)
  test(`${part}: Shift held down, which repeats, changes nothing between the two presses of a double click`, async () => {
    await withPage({ part }, async (page) => {
      await enter(page, part);
      const before = await names(page);
      const at = await middle(row(page, "Ada Brandt"));
      await page.keyboard.down("Shift");
      await press(page, at);
      await page.keyboard.down("Shift");
      await settled(page);
      expect(await names(page)).toEqual(before);
      await press(page, at, 2);
      await page.keyboard.up("Shift");
      await settled(page);
      expect(await chosen(page)).toEqual(["Ada Brandt"]);
    });
  });

test("eight: after a press that opened the list and ended on a row, the keys go on from that row", async () => {
  await withPage({ part: "eight" }, async (page) => {
    // the list's behaviour takes over with the first opening
    await enter(page, "eight");
    await page.keyboard.press("Escape");
    await page.getByRole("option").first().waitFor({ state: "hidden" });
    await later(page);
    const field = await middle(page.locator("[data-k2-part=Select]"));
    await page.mouse.move(field.x, field.y);
    await page.mouse.down();
    await page.getByRole("option").first().waitFor();
    await settled(page);
    const third = await middle(row(page, "Ada Conrad"));
    await page.mouse.move(third.x, third.y, { steps: 5 });
    // letting go counts once the press has lasted 200 ms
    await wait(page, 300);
    await page.mouse.up();
    await settled(page);
    expect(await chosen(page)).toEqual(["Ada Conrad"]);
    await page.keyboard.press("Enter");
    expect(await chosen(page)).toEqual(["Ada Conrad"]);
    for (let turn = 1; turn <= 2; turn += 1) {
      await page.keyboard.press("ArrowDown");
      await settled(page);
      await page.keyboard.press("Enter");
    }
    expect(await chosen(page)).toEqual(["Ada Conrad", "Ada Ebert", "Ada Falk"]);
  });
}, 30_000);

// What stood there at the last press already is no second tap, however near it is.
test("select: a button right below the list counts for a finger at once after the last row", async () => {
  await withPage({ part: "select", width: 390 }, async (page) => {
    await enter(page, "select");
    // five rows and nothing below them, and they stay
    await search(page, "clara");
    await page.evaluate(() => {
      window.__hold = true;
    });
    const list = (await page.locator(".k2-menu").boundingBox())!;
    const last = (await page.getByRole("option").last().boundingBox())!;
    const y = list.y + list.height + 1;
    await page.evaluate((top) => {
      const button = document.createElement("button");
      button.textContent = "Move";
      button.style.cssText = `position:fixed;z-index:9;left:0;top:${top}px;width:100%;height:44px`;
      button.onclick = () => (window.__chosen = ["Move"]);
      document.querySelector(".k2-ui")!.append(button);
    }, y);
    const at = { x: last.x + last.width / 2, y: last.y + last.height - 4 };
    expect(y + 4 - at.y).toBeLessThan(24);
    await press(page, at);
    expect(await chosen(page)).toHaveLength(1);
    await wait(page, 120);
    await press(page, { x: at.x, y: y + 4 });
    expect(await chosen(page)).toEqual(["Move"]);
  });
}, 30_000);

test("chips: a finger that takes out two chips above each other takes out both, however near their crosses are", async () => {
  const all = ["Ada Falk", "Ben Falk", "Ida Falk", "Edda Falk", "Finn Falk", "Greta Falk", "Henri Falk", "Clara Falk", "Dario Falk"];
  await withPage({ part: "chips", width: 390, chosen: all }, async (page) => {
    const boxes = await page
      .locator(".k2-chip-x")
      .evaluateAll((crosses) => crosses.map((cross) => cross.getBoundingClientRect().toJSON() as DOMRect));
    // the lower one first: what stands before it stays where it is
    const pairs = boxes.flatMap((low, two) =>
      boxes.slice(0, two).flatMap((high, one) => {
        const from = { x: low.x + low.width / 2, y: low.y + low.height * 0.2 };
        const to = { x: high.x + high.width / 2, y: high.y + high.height * 0.8 };
        return high.bottom <= low.top ? [{ one, two, from, to, far: Math.hypot(from.x - to.x, from.y - to.y) }] : [];
      }),
    );
    const near = pairs.sort((a, b) => a.far - b.far)[0]!;
    expect(near.far).toBeLessThan(24);
    await press(page, near.from);
    await wait(page, 150);
    await press(page, near.to);
    expect(await chosen(page)).toEqual(all.filter((_, index) => index !== near.one && index !== near.two));
  });
}, 30_000);

// Under the finger a second tap and one that is meant for a new button look the same, so there the button waits.
for (const width of WIDTHS)
  for (const part of ["select", "closing"] as const)
    test(`${part}, ${width} px: a button that comes with the choice counts at once beside the pressed spot, and on it after half a second`, async () => {
      for (const aside of [0, 60])
        await withPage({ part, width }, async (page) => {
          await enter(page, part);
          if (part === "closing") await search(page, "clara");
          const at = await middle(page.getByRole("option").nth(1));
          await page.evaluate(({ x, y }) => {
            document.addEventListener(
              "click",
              () => {
                const button = document.createElement("button");
                button.textContent = "Move";
                // above the list, which stays open in one of them
                button.popover = "manual";
                button.style.cssText = `inset:${y - 16}px auto auto ${x - 90}px;margin:0;width:180px;height:32px`;
                button.onclick = () => (window.__chosen = ["Move"]);
                document.querySelector(".k2-ui")!.append(button);
                button.showPopover();
              },
              { once: true },
            );
          }, at);
          await press(page, at);
          const [name] = await chosen(page);
          await wait(page, 120);
          await press(page, { x: at.x + aside, y: at.y });
          expect({ aside, chosen: await chosen(page) }).toEqual({ aside, chosen: [aside ? "Move" : name!] });
          await later(page);
          await press(page, at);
          expect(await chosen(page)).toEqual(["Move"]);
        });
    }, 30_000);

// In a narrow window the list covers no button of the dialog.
test("select: a button that the longer list covered counts as soon as a person can have seen it", async () => {
  await withPage({ part: "select", dialog: true }, async (page) => {
    await enter(page, "select");
    await page.evaluate(() => {
      window.__hold = true;
      document.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("button")?.textContent === "Add") window.__chosen = ["Add"];
      });
    });
    const at = await middle(page.getByRole("button", { name: "Add", exact: true }));
    const covered = () => page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest("[data-k2-part='Select.list']"), at);
    expect(await covered()).toBe(true);
    await ask(page, "ben albers");
    await giveAll(page);
    expect(await covered()).toBe(false);
    await press(page, at);
    expect({ chosen: await chosen(page), rows: await names(page) }).toEqual({ chosen: [], rows: ["Ben Albers"] });
    await wait(page, READ);
    await press(page, at);
    expect(await chosen(page)).toEqual(["Add"]);
  });
}, 30_000);

test("tags: a name typed again at once and taken with Enter stays chosen", async () => {
  await withPage({ part: "tags" }, async (page) => {
    await enter(page, "tags");
    // press, text and Enter in one go, before any timer of the page
    await row(page, "Ada Conrad").evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: x + width / 2, clientY: y + height / 2, detail: 1 };
      element.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerType: "mouse", buttons: 1 }));
      element.dispatchEvent(new PointerEvent("pointerup", { ...at, pointerType: "mouse" }));
      element.dispatchEvent(new MouseEvent("click", at));
      const input = document.querySelector<HTMLInputElement>("[data-tags] input")!;
      input.focus();
      input.value = "Ada Conrad";
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(await chosen(page)).toEqual(["Ada Conrad"]);
  });
}, 30_000);

for (const part of ["select", "picker", "lookup", "one"] as const)
  test(`${part}: while the main button is down the list keeps its rows, and the press takes the row it began on`, async () => {
    await withPage({ part }, async (page) => {
      await enter(page, part);
      await page.evaluate(() => {
        window.__hold = true;
      });
      const before = await names(page);
      const at = await middle(row(page, "Ada Conrad"));
      await page.mouse.move(at.x, at.y);
      for (const [button, end] of [
        ["right", at],
        ["middle", at],
        ["left", { x: at.x, y: 3 }],
        ["left", at],
      ] as const) {
        await input(page).fill("");
        await ask(page, "clara");
        await page.mouse.move(at.x, at.y);
        await page.mouse.down({ button });
        await giveAll(page);
        if (button === "left") expect(await names(page)).toEqual(before);
        await page.mouse.move(end.x, end.y);
        await page.mouse.up({ button });
        await page
          .waitForFunction(
            () => document.querySelector('[role="option"][aria-selected="false"]')?.textContent?.includes("Clara"),
            undefined,
            {
              timeout: end === at && button === "left" && part !== "lookup" && part !== "one" ? 1 : 5000,
            },
          )
          .catch(() => undefined);
        expect({ button, chosen: await chosen(page) }).toEqual({ button, chosen: button === "left" && end === at ? ["Ada Conrad"] : [] });
        if (button === "left" && end === at) break;
        // back to the first page
        await input(page).fill("");
        await page.waitForFunction(() => window.__pressAnswers.at(-1)?.query === "");
        await giveAll(page);
        // all-forms: the page holds one list
        await page.waitForFunction((count) => document.querySelectorAll('[role="option"]').length === count, before.length);
        await page.evaluate(() => {
          window.__pressAnswers = [];
        });
        await later(page);
      }
    });
  }, 40_000);

for (const part of ["select", "options", "picker", "tags"] as const)
  test(`${part}: a list that scrolls under a press takes nobody`, async () => {
    await withPage({ part, height: part === "select" ? 300 : 420 }, async (page) => {
      await enter(page, part);
      const name = (await names(page))[2]!;
      const at = await middle(row(page, name));
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.wheel(0, 90);
      await page.waitForFunction(
        ([x, y, name]) =>
          !document
            .elementFromPoint(x as number, y as number)
            ?.closest('[role="option"]')
            ?.textContent?.includes(name as string),
        [at.x, at.y, name],
      );
      await page.mouse.up();
      await settled(page);
      expect(await chosen(page)).toEqual([]);
    });
  }, 30_000);

for (const width of WIDTHS)
  for (const part of ["select", "options", "picker", "tags", "chips"] as const)
    test(`${part}, ${width} px: a double click on the cross of a chip removes one chip`, async () => {
      const all = ["Ada Falk", "Ben Falk", "Ida Falk", "Edda Falk", "Finn Falk"];
      await withPage({ part, width, chosen: all }, async (page) => {
        if (part === "picker") await enter(page, part);
        const cross = page.locator(".k2-chip-x");
        for (const [turn, gap] of [0, 80, 150, 300].entries()) {
          const at = await middle(cross.first());
          await press(page, at);
          await wait(page, gap);
          await press(page, at, 2);
          await later(page);
          expect({ gap, chosen: await chosen(page) }).toEqual({ gap, chosen: all.slice(turn + 1) });
        }
      });
    }, 30_000);

// The cause of a red run of the Spaces test in #6799. A person types a name that the first page shows already, and presses
// it there. The answer comes in between: the list is one row long now, the press lands beside it, and a press beside a
// list closed it and forgot the text.
for (const width of WIDTHS)
  for (const part of ["select", "picker"] as const)
    test(`${part}, ${width} px: a press where the row stood until the answer came keeps the list, the text and the row`, async () => {
      await withPage({ part, width }, async (page) => {
        await enter(page, part);
        await page.evaluate(() => {
          window.__hold = true;
        });
        const at = await middle(row(page, "Ben Albers"));
        await ask(page, "ben albers");
        await giveAll(page);
        expect(await names(page)).toEqual(["Ben Albers"]);
        await press(page, at);
        await wait(page, READ);
        expect({ text: await input(page).inputValue(), rows: await names(page), chosen: await chosen(page) }).toEqual({
          text: "ben albers",
          rows: ["Ben Albers"],
          chosen: [],
        });
        // answers of earlier searches that come late, and the same answer again, change nothing
        await giveAll(page);
        expect(await names(page)).toEqual(["Ben Albers"]);
        await press(page, await middle(row(page, "Ben Albers")));
        expect(await chosen(page)).toEqual(["Ben Albers"]);
      });
    }, 30_000);

// Playwright holds a finger down in Chromium alone. A row that an answer drew anew under a finger counted as a place beside
// the list and the dialog around it, so both closed.
test.if(browserName === "chromium")(
  "a finger that rests while an answer comes takes its row, and one that scrolls takes nobody",
  async () => {
    await withPage({ part: "select", width: 390, dialog: true }, async (page) => {
      await enter(page, "select");
      await page.evaluate(() => {
        window.__hold = true;
      });
      const finger = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: Point) =>
        finger.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
      const at = await middle(row(page, "Ada Conrad"));
      await ask(page, "ada");
      await touch("touchStart", at);
      await giveAll(page);
      await touch("touchEnd");
      await settled(page);
      expect(await chosen(page)).toEqual(["Ada Conrad"]);
      expect(await page.getByRole("dialog").count()).toBe(1);
      await later(page);
      await page.evaluate(() => {
        window.__pressAnswers = [];
      });
      await ask(page, "ben");
      await giveAll(page);
      const next = await middle(row(page, "Ben Conrad"));
      await touch("touchStart", next);
      for (const by of [20, 40, 60]) await touch("touchMove", { x: next.x, y: next.y - by });
      await touch("touchEnd");
      await settled(page);
      expect(await chosen(page)).toEqual(["Ada Conrad"]);
    });
  },
  30_000,
);

// The list closes with the choice, and what lies below must not get the second press: beside a dialog it would close it.
for (const width of WIDTHS)
  test(`${width} px: the second press after a list that closed does nothing below it`, async () => {
    await withPage({ part: "closing", width, dialog: true, height: 460 }, async (page) => {
      const pressed = () =>
        page.evaluate(() => {
          const heard: string[] = [];
          Object.assign(window, { heard });
          for (const type of ["pointerdown", "mousedown", "click"])
            document.addEventListener(type, (event) => heard.push(event.type), true);
        });
      await enter(page, "closing");
      for (const [turn, gap] of [0, 150, 300].entries()) {
        await search(page, "clara");
        const at = await middle(page.locator('[role="option"][aria-selected="false"]').first());
        await press(page, at);
        await wait(page, gap);
        await pressed();
        await press(page, at, 2);
        expect(await page.evaluate(() => (window as unknown as { heard: string[] }).heard)).toEqual([]);
        await later(page);
        expect(await page.getByRole("dialog").count()).toBe(1);
        expect(await chosen(page)).toHaveLength(turn + 1);
      }
    });
  }, 30_000);

/** Which row is marked, which one the mouse is on, and how both look. */
const looks = (page: Page) =>
  page.evaluate(() => {
    const look = (row: Element | null) => {
      if (!row) return undefined;
      const { backgroundColor, boxShadow } = getComputedStyle(row);
      return { name: row.querySelector(".k2-mi-label")!.textContent, backgroundColor, ring: boxShadow !== "none" };
    };
    return { marked: look(document.querySelector("[data-highlighted]")), under: look(document.querySelector('[role="option"]:hover')) };
  });
/** The contrast of the quiet words on the marked row. */
const contrast = (page: Page) =>
  page.evaluate(() => {
    const light = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.map((part) => {
        const value = Number(part) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const row = document.querySelector("[data-highlighted]")!;
    const words = row.querySelector(".k2-mi-meta") ?? row.querySelector(".k2-mi-label")!;
    const [a, b] = [light(getComputedStyle(words).color), light(getComputedStyle(row).backgroundColor)].sort((one, two) => two - one);
    return (a! + 0.05) / (b! + 0.05);
  });

for (const dark of [false, true])
  for (const part of ["select", "closing", "options", "picker", "tags"] as const)
    test(`${part}${dark ? ", dark" : ""}: the mouse only shows its row, and Enter takes the marked one, which stands out`, async () => {
      await withPage({ part, dark }, async (page) => {
        await enter(page, part);
        await search(page, "clara");
        const at = await middle(row(page, "Clara Conrad"));
        await page.mouse.move(at.x - 3, at.y);
        await page.mouse.move(at.x, at.y);
        await settled(page);
        // what a person typed is a tag of its own, so nothing is marked there before the arrows
        if (part === "tags") {
          expect((await looks(page)).marked).toBeUndefined();
          await page.keyboard.press("ArrowDown");
          await settled(page);
        }
        const { marked, under } = await looks(page);
        expect(under).toMatchObject({ name: "Clara Conrad", ring: false });
        expect(marked).toMatchObject({ name: "Clara Albers", ring: true });
        expect(marked!.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
        expect(await contrast(page)).toBeGreaterThanOrEqual(4.5);
        await shot(page, `enter-${part}${dark ? "-dark" : ""}`);
        await page.keyboard.press("Enter");
        expect(await chosen(page)).toEqual(["Clara Albers"]);
        await wait(page, 100);
        await settled(page);
        // nothing is marked now, so a second Enter and one that is held take nobody, wherever the mouse is
        await page.mouse.move(at.x + 2, at.y);
        await page.keyboard.press("Enter");
        for (let held = 0; held < 3; held += 1) await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        expect(await chosen(page)).toEqual(["Clara Albers"]);
      });
    }, 30_000);

test("lookup: Enter in the search takes nobody, and the arrows ring the row that it takes", async () => {
  for (const dark of [false, true])
    await withPage({ part: "lookup", dark }, async (page) => {
      await search(page, "clara");
      const at = await middle(row(page, "Clara Conrad"));
      await page.mouse.move(at.x, at.y);
      await page.keyboard.press("Enter");
      expect(await chosen(page)).toEqual([]);
      await page.keyboard.press("ArrowDown");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain("Clara Albers");
      await settled(page);
      expect(await page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow)).not.toBe("none");
      await shot(page, `enter-lookup${dark ? "-dark" : ""}`);
      await page.keyboard.press("Enter");
      expect(await chosen(page)).toEqual(["Clara Albers"]);
    });
}, 30_000);

/** The rows of a field's own list, and those of the `Lookup` below it that nothing covers, each with a point on it. */
const listed = (page: Page, name: string) => page.locator(".k2-menu, .k2-picker").getByRole("option").filter({ hasText: name });
const guests = (page: Page) =>
  page.locator('.k2-lookup [role="option"][aria-selected="false"]').evaluateAll((rows) =>
    rows.flatMap((row) => {
      const { x, y, height } = row.getBoundingClientRect();
      const at = { x: x + 40, y: y + height / 2 };
      const words = [...row.querySelector(".k2-opt-label")!.childNodes].flatMap((node) => (node instanceof Text ? node.data : []));
      return row.contains(document.elementFromPoint(at.x, at.y)) ? [{ name: words.join("").trim(), at }] : [];
    }),
  );
const looked = (page: Page) => page.evaluate(() => [...window.__looked]);

// Two lists on one page: the rows of a `Lookup` take the presses on them, also right after one in another field, whose list
// still lies on the page or closes with it. On a phone the Picker lies over the whole page, so nobody reaches a Lookup from it.
for (const width of WIDTHS)
  for (const part of width === 390 ? (["select", "closing"] as const) : (["select", "closing", "picker"] as const))
    test(`${part}, ${width} px: beside a Lookup a double click takes its row once, and quick presses in the Lookup take theirs`, async () => {
      await withPage({ part, width, lookup: true }, async (page) => {
        const invited: string[] = [];
        for (const [turn, name] of ["Clara Brandt", "Dario Brandt"].entries()) {
          await page.evaluate(() => {
            window.__hold = false;
          });
          await enter(page, part);
          await input(page).fill(name);
          await listed(page, name).waitFor();
          await settled(page);
          await page.evaluate(() => {
            window.__hold = true;
          });
          await pass(page, READ);
          const at = await middle(listed(page, name));
          await press(page, at);
          await wait(page, 80);
          await press(page, at, 2);
          expect(await chosen(page)).toHaveLength(turn + 1);
          for (let quick = 0; quick < 3; quick += 1) {
            await wait(page, 80);
            // settled: the list of the other field may still be closing, and a quick person does not wait for it
            const guest = (await guests(page)).at(-1)!;
            await press(page, guest.at);
            invited.push(guest.name);
            expect({ turn, quick, looked: (await looked(page)).toSorted() }).toEqual({ turn, quick, looked: invited.toSorted() });
          }
          expect(await chosen(page)).toHaveLength(turn + 1);
          await later(page);
        }
      });
    }, 30_000);

for (const width of WIDTHS)
  test(`select, ${width} px: a row of a Lookup that the longer list covered counts as soon as a person can have seen it`, async () => {
    for (const gap of [READ, 400])
      await withPage({ part: "select", width, lookup: true }, async (page) => {
        await enter(page, "select");
        const before = new Set((await guests(page)).map(({ name }) => name));
        await input(page).fill("clara brandt");
        await listed(page, "Ada Albers").waitFor({ state: "hidden" });
        await settled(page);
        const guest = (await guests(page)).find(({ name }) => !before.has(name))!;
        await pass(page, gap);
        await press(page, guest.at);
        expect({ gap, looked: await looked(page) }).toEqual({ gap, looked: [guest.name] });
      });
  }, 30_000);

test("a click without a press, as voice control and a screen reader send it, always counts", async () => {
  await withPage({ part: "picker" }, async (page) => {
    await enter(page, "picker");
    const first = row(page, "Ada Albers");
    await press(page, await middle(first));
    await first.evaluate((element) => element instanceof HTMLElement && element.click());
    expect(await chosen(page)).toEqual([]);
  });
}, 30_000);
