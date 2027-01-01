import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-segmented-glide.client";

// The white field of a segmented control glides to a new choice, in every place of @k2b/ui that draws one
// (test/v2-segmented-glide.client.tsx). The glide is held at its start by a paused animation, and each test sets the
// time it looks at, so nothing here waits for a motion.

const ui = resolve(import.meta.dir, "../..");
const css = `${readFileSync(resolve(ui, "dist/styles.css"), "utf8")}\n${shippedV2Sheet(ui)}`;
/** A control of an application's own, drawn from the tokens as the applications draw theirs. */
const ownCss = `.own{display:inline-flex;gap:var(--k2-seg-gap);padding:var(--k2-seg-gap);border:0;background:var(--k2-seg-track);height:36px}
.own label{position:relative;display:inline-flex;align-items:center;padding:0 12px;border-radius:var(--k2-seg-value-radius);transition:background-color var(--k2-seg-change)}
.own input{position:absolute;inset:0;margin:0;opacity:0}
.covered input{width:100%;height:100%}
.own label:has(input:checked){background:var(--k2-seg-chosen);box-shadow:var(--k2-seg-shadow)}`;
const held = "<style data-held>[data-k2-seg-glide]::before { animation-play-state: paused !important; }</style>";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-segmented-glide.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, options: BrowserContextOptions = {}, html = "") => {
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    const body = `<!doctype html><html lang="en" ${html}><head><meta charset="utf-8"><style>${css}</style><style>${ownCss} body{margin:0;font-family:sans-serif} [data-cell]{margin:12px;width:360px}</style>${held}</head><body class="k2-ui"><div id="root"></div></body></html>`;
    // a real address, so that a value with its own address can open it in place
    await page.route("http://k2.test/**", (route) => route.fulfill({ contentType: "text/html", body }));
    await page.goto("http://k2.test/");
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

type Rect = { x: number; width: number };
const rectOf = (value: Locator): Promise<Rect & { y: number }> =>
  value.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width };
  });
/** Where the field of a gliding value is drawn at `time`; fails when the value has no field of its own. */
const fieldAt = (value: Locator, time: number): Promise<Rect> =>
  value.evaluate((element, time) => {
    const glides = element
      .getAnimations({ subtree: true })
      .filter((animation) => animation.timeline === document.timeline && animation instanceof CSSAnimation);
    if (glides.length !== 2) throw new Error(`no field glides here: ${glides.length} animations`);
    for (const glide of glides) glide.currentTime = time;
    // the field is as large as its value, never as large as something around it
    const field = getComputedStyle(element, "::before");
    const sized = element instanceof HTMLElement && [element.clientWidth, element.clientHeight];
    if (!sized || Math.abs(sized[0]! - Number.parseFloat(field.width)) > 1 || Math.abs(sized[1]! - Number.parseFloat(field.height)) > 1)
      throw new Error(`the field is ${field.width} by ${field.height}, its value ${sized}`);
    const box = element.getBoundingClientRect();
    const { a, e } = new DOMMatrixReadOnly(getComputedStyle(element, "::before").transform);
    return { x: box.x + e, width: box.width * a };
  }, time);
const background = (value: Locator) => value.evaluate((element) => getComputedStyle(element).backgroundColor);
const near = (got: Rect, want: Rect, label: string) => {
  expect(Math.abs(got.x - want.x), `${label}: x ${got.x} is not ${want.x}`).toBeLessThanOrEqual(1.5);
  expect(Math.abs(got.width - want.width), `${label}: width ${got.width} is not ${want.width}`).toBeLessThanOrEqual(1.5);
};
/** How many values glide, in the whole page. */
const gliding = (page: Page) => page.locator("[data-k2-seg-glide], [data-k2-seg-gliding]").count();
const finish = async (page: Page) => {
  await page.evaluate(() => {
    for (const animation of document.getAnimations())
      if (animation.timeline === document.timeline && animation instanceof CSSAnimation) animation.finish();
  });
  await page.waitForFunction(() => !document.querySelector("[data-k2-seg-glide], [data-k2-seg-gliding]"));
};

/** A value that carries the mark; the stylesheet names the same marks. */
const marked =
  '[aria-checked="true"], [aria-pressed="true"], [aria-current]:not([aria-current="false"]), [data-selected="true"], :has(> input:checked)';

/** A choice from `from` to `to`: at the start the field stands at the old value, on the way between, at the end at the new. */
const glides = async (page: Page, from: Locator, to: Locator, choose: () => Promise<unknown>, label: string) => {
  // a menu or a picker that has just opened is still being put in its place
  await settled(page);
  const old = await rectOf(from);
  await choose();
  // an address link marks its value in a view transition, which may start after the click has returned
  await to.and(page.locator(marked)).waitFor();
  const next = await rectOf(to);
  near(await fieldAt(to, 0), old, `${label} start`);
  const middle = await fieldAt(to, 40);
  expect(middle.x, `${label} middle`).toBeGreaterThan(Math.min(old.x, next.x));
  expect(middle.x, `${label} middle`).toBeLessThan(Math.max(old.x, next.x));
  // the field alone is white while it glides
  expect(await background(to), label).toBe("rgba(0, 0, 0, 0)");
  expect(await background(from), label).toBe("rgba(0, 0, 0, 0)");
  near(await fieldAt(to, 180), next, `${label} end`);
  await finish(page);
  // at its end the field becomes the value's own background at once, with no fade
  expect(
    await to.evaluate((element) =>
      element
        .getAnimations()
        .flatMap((each) => (each instanceof CSSTransition ? [each.transitionProperty] : []))
        .filter((property) => property === "background-color" || property === "box-shadow"),
    ),
    label,
  ).toEqual([]);
  expect(await background(to), label).not.toBe("rgba(0, 0, 0, 0)");
};

const cell = (page: Page, name: string) => page.locator(`[data-cell="${name}"]`);
const radio = (page: Page, name: string, label: string) => cell(page, name).getByRole("radio", { name: label, exact: true });

test("the field glides from the old value to the new one in every place that draws the control", async () => {
  await withPage(async (page) => {
    // nothing glides when the page opens
    expect(await gliding(page)).toBe(0);
    for (const name of ["v2", "wide", "v1"]) {
      await glides(page, radio(page, name, "Day"), radio(page, name, "Month"), () => radio(page, name, "Month").click(), name);
    }
    await glides(page, radio(page, "icons", "Left"), radio(page, "icons", "Right"), () => radio(page, "icons", "Right").click(), "icons");
    const link = (label: string) => cell(page, "link").getByRole("link", { name: label });
    await glides(page, link("Day"), link("Month"), () => link("Month").click(), "link");
    const tool = (label: string) => cell(page, "tools").getByRole("button", { name: label });
    await glides(page, tool("list"), tool("grid"), () => tool("grid").click(), "tools");
    const size = cell(page, "board").getByRole("radio");
    await glides(page, size.nth(0), size.nth(2), () => size.nth(2).click(), "board");
    const own = cell(page, "own").locator("label");
    await glides(page, own.nth(0), own.nth(2), () => own.nth(2).click(), "own radios");
    await cell(page, "own").locator("input").nth(2).focus();
    // settled: the glide is held at its start, and focus moves no layout
    await glides(page, own.nth(2), own.nth(1), () => page.keyboard.press("ArrowLeft"), "own radios, arrows");

    await cell(page, "menu").getByRole("button", { name: "Order" }).click();
    const order = (label: string) => page.getByRole("menuitemradio", { name: label });
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    await glides(page, order("new"), order("old"), () => order("old").click(), "menu row");
    await page.keyboard.press("Escape");

    await cell(page, "groups").getByRole("button").click();
    const group = page.locator(".k2-icons-groups [role=radio]");
    const chosen = group.and(page.locator('[aria-checked="true"]'));
    const first = Number(await chosen.evaluate((value) => [...value.parentElement!.children].indexOf(value)));
    const next = first === 0 ? 1 : 0;
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    await glides(page, group.nth(first), group.nth(next), () => group.nth(next).click(), "icon groups");
  });
}, 60_000);

test("a mirrored page: the field glides the same way", async () => {
  await withPage(
    async (page) => {
      await glides(page, radio(page, "v2", "Day"), radio(page, "v2", "Month"), () => radio(page, "v2", "Month").click(), "rtl");
    },
    {},
    'dir="rtl"',
  );
}, 20_000);

test("a choice in the middle of a glide starts where the field is, also back and three in a row with the arrows", async () => {
  await withPage(async (page) => {
    const [day, week, month] = ["Day", "Work week", "Month"].map((label) => radio(page, "v2", label)) as [Locator, Locator, Locator];
    await month.click();
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    const onTheWay = await fieldAt(month, 30);
    await day.click();
    // back to the value it came from: from here, not from the end
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    near(await fieldAt(day, 0), onTheWay, "back");
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    const again = await fieldAt(day, 30);
    await week.click();
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    near(await fieldAt(week, 0), again, "second choice");
    // three choices with no time between them
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    expect(await week.getAttribute("aria-checked")).toBe("true");
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    near(await fieldAt(week, 0), again, "three arrows");
    expect(await page.locator("[data-k2-seg-glide]").count()).toBe(1);
    // the ring stays on the chosen value, over the field
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    expect(await week.evaluate((value) => [getComputedStyle(value).outlineStyle, getComputedStyle(value).zIndex])).toEqual([
      "solid",
      "auto",
    ]);
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    near(await fieldAt(week, 180), await rectOf(week), "end");
    await finish(page);
  });
}, 20_000);

test("native radios that cover their value: a second choice starts where the field is when the press ends", async () => {
  await withPage(async (page) => {
    const [never, ask, automatic] = ["never", "ask", "automatic"].map((label) =>
      cell(page, "covered").locator("label", { hasText: label }),
    ) as [Locator, Locator, Locator];
    await automatic.click();
    // settled: a value keeps its place while the field glides
    const place = await rectOf(never);
    await page.mouse.move(place.x + place.width / 2, place.y + 10);
    await page.mouse.down();
    // settled: the glide is held at its start; here it goes on while the button is held
    const released = await fieldAt(automatic, 120);
    await page.mouse.up();
    // settled: the glide is held at its start, and the mark changes as the press ends
    near(await fieldAt(never, 0), released, "mouse");
    // the space bar chooses as it is let go, too
    await ask.locator("input").focus();
    await page.keyboard.down(" ");
    // settled: the glide is held at its start, and nothing is chosen before the key is let go
    const held = await fieldAt(never, 90);
    await page.keyboard.up(" ");
    // settled: the glide is held at its start, and the mark changes as the key is let go
    near(await fieldAt(ask, 0), held, "space");
  });
}, 20_000);

test("a press that chooses nothing leaves no glide behind for a later value of the program", async () => {
  await withPage(async (page) => {
    // the page's clock stands still but for the steps of this test
    await page.evaluate(() => {
      let now = performance.now();
      performance.now = () => now;
      window.addEventListener("k2-later", () => (now += 1500));
    });
    const later = () => page.evaluate(() => window.dispatchEvent(new Event("k2-later")));
    const show = (value: string) => page.evaluate((value) => window.__k2GlideShow(value), value);
    const [day, week, month] = ["Day", "Work week", "Month"].map((label) => radio(page, "asked", label)) as [Locator, Locator, Locator];
    // the chosen value, by pointer and by the space bar
    await day.click();
    await show("month");
    await settled(page);
    expect(await gliding(page), "chosen value").toBe(0);
    await month.press(" ");
    await show("day");
    await settled(page);
    expect(await gliding(page), "chosen value, space bar").toBe(0);
    // a refused choice
    await week.click();
    await later();
    await show("month");
    await settled(page);
    expect(await gliding(page), "refused").toBe(0);
    expect(await background(month)).not.toBe("rgba(0, 0, 0, 0)");
    // a head's group whose only pressed button is switched off by a press
    const tool = (label: string) => cell(page, "tools").getByRole("button", { name: label });
    await tool("list").click();
    await later();
    await tool("grid").click();
    expect(await tool("grid").getAttribute("aria-pressed")).toBe("true");
    await settled(page);
    expect(await gliding(page), "switched off").toBe(0);
  });
}, 20_000);

test("a menu's tiles keep their own look and nothing glides", async () => {
  await withPage(async (page) => {
    await cell(page, "tiles").getByRole("button", { name: "Arrange" }).click();
    const tile = (label: string) => page.getByRole("menuitemradio", { name: label });
    await tile("three").click();
    expect(await tile("three").getAttribute("aria-checked")).toBe("true");
    expect(await gliding(page)).toBe(0);
  });
}, 20_000);

test("an application that refuses, delays or answers with another value never shows a field away from its mark", async () => {
  await withPage(async (page) => {
    // its answers come in time: the page's clock stands still
    await page.evaluate(() => {
      const now = performance.now();
      performance.now = () => now;
    });
    const [day, week, month] = ["Day", "Work week", "Month"].map((label) => radio(page, "asked", label)) as [Locator, Locator, Locator];
    // refused: the value stays, and so does the field
    await month.click();
    expect(await page.evaluate(() => window.__k2GlideAsked)).toBe("month");
    await settled(page);
    expect(await page.locator("[data-k2-seg-glide], [data-k2-seg-gliding]").count()).toBe(0);
    expect(await background(day)).not.toBe("rgba(0, 0, 0, 0)");
    // later, after a width change: from where the old value stands now
    await week.click();
    await settled(page);
    await page.addStyleTag({ content: '[data-cell="asked"] { margin-left: 200px !important; }' });
    await settled(page);
    expect(await gliding(page)).toBe(0);
    await glides(page, day, week, () => page.evaluate(() => window.__k2GlideShow("week")), "delayed");
    // a third value
    await day.click();
    // settled: the glide is held at its start, and the mark and the fill change in the press itself
    await glides(page, week, month, () => page.evaluate(() => window.__k2GlideShow("month")), "third");
    // the program moves the mark in the middle of a glide: no field stays behind
    await day.click();
    await page.evaluate(() => window.__k2GlideShow("day"));
    await settled(page);
    await page.evaluate(() => window.__k2GlideShow("week"));
    await settled(page);
    expect(await day.evaluate((value) => getComputedStyle(value, "::before").content)).toBe("none");
    expect(await background(week)).not.toBe("rgba(0, 0, 0, 0)");
  });
}, 20_000);

test("a value the program sets, a new width and a new font move nothing", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__k2GlideShow("month"));
    await settled(page);
    await page.setViewportSize({ width: 390, height: 800 });
    await settled(page);
    await page.addStyleTag({ content: "body, button { font-family: monospace !important; }" });
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    expect(await gliding(page)).toBe(0);
    expect(
      await page.evaluate(
        () => document.getAnimations().filter((each) => each.timeline === document.timeline && each instanceof CSSAnimation).length,
      ),
    ).toBe(0);
  });
}, 20_000);

for (const [name, options, html] of [
  ["the system's reduced motion", { reducedMotion: "reduce" }, ""],
  ["data-k2b-motion", {}, 'data-k2b-motion="reduced"'],
  ["forced colours", { forcedColors: "active" }, ""],
] as const)
  test(`${name}: the value is chosen at once, with no glide`, async () => {
    await withPage(
      async (page) => {
        for (const library of ["v2", "v1"]) {
          await radio(page, library, "Month").click();
          expect(await gliding(page)).toBe(0);
          expect(await radio(page, library, "Month").getAttribute("aria-checked")).toBe("true");
          // the value's own background takes its 150 ms, as before
          await radio(page, library, "Month").evaluate((value) => Promise.all(value.getAnimations().map((each) => each.finished)));
          // settled: every transition of the value has finished
          expect(await background(radio(page, library, "Month")), library).not.toBe("rgba(0, 0, 0, 0)");
        }
      },
      options,
      html,
    );
  }, 20_000);
