import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-time-and-days.demo";

// A time of day (`TimeInput`) and the days of a week as one row of chips (`Choice multiple inline`) in a real engine
// with v2.css, at 1440 and 390, light and dark. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.K2B_UI_SHOTS;
const dist = resolve(import.meta.dir, "../../dist");

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-time-and-days"), serverMarkup("../v2-time-and-days"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, options: { width?: number; dark?: boolean } = {}) => {
  const width = options.width ?? 1440;
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    // the words stand in the real IBM Plex Sans the app ships (packages/ui/dist), so the pictures and the measures are
    // what a person sees, not a wider fallback font
    const html = `<!doctype html><html lang="de"${options.dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/plex.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`;
    await page.route("http://k2-time.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
      return route.fulfill({ path: resolve(dist, `.${path}`) });
    });
    await page.goto("http://k2-time.test/");
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await page.evaluate(async () => {
      await Promise.all(["400 14px", "500 12px", "500 14px"].map((font) => document.fonts.load(`${font} 'IBM Plex Sans'`)));
    });
    await settled(page);
    await run(page);
    if (shots) await page.screenshot({ path: join(shots, `time-and-days-${width}-${options.dark ? "dark" : "light"}.png`) });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const deeds = (page: Page) => page.evaluate(() => window.__deeds ?? []);
const time = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });

test("server markup: a time is a text field with its value, the days are checkboxes named by their whole words", () => {
  expect(markup).toContain('data-k2-part="TimeInput"');
  expect(markup).toContain('value="09:00"');
  expect(markup).toContain('inputmode="numeric"');
  expect(markup).toContain('data-inline=""');
  expect(markup.match(/type="checkbox"/g)?.length).toBe(7);
  expect(markup).toContain('<span class="k2-hidden-text">Montag</span>');
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`metrics at ${width}${dark ? " dark" : ""}: a time is as high as a text field on its row, the days are 36 px chips without overflow`, async () => {
      await withPage(
        async (page) => {
          const [timeBox, inputBox] = [
            await page.locator('[data-k2-part="TimeInput"]').nth(2).boundingBox(),
            await page.getByRole("textbox", { name: "Titel", exact: true }).locator("..").boundingBox(),
          ];
          expect(timeBox?.height).toBe(width < 768 ? 44 : 36);
          expect(timeBox?.height).toBe(inputBox?.height);
          // on the phone a row of fields stacks, so the two stand on one line only on the desktop
          if (width > 390) expect(timeBox?.y).toBe(inputBox?.y);
          else expect(timeBox?.x).toBe(inputBox?.x);
          const chips = page.locator(".k2-choice-chip > .k2-chip");
          expect(await chips.count()).toBe(7);
          const boxes = await chips.evaluateAll((elements) =>
            elements.map((element) => {
              const box = element.getBoundingClientRect();
              return { y: box.y, height: box.height, right: box.right };
            }),
          );
          for (const box of boxes) expect(box.height).toBe(36);
          // the week stands as one row: at 390 it still fits the column, so nothing wraps
          expect(new Set(boxes.map((box) => box.y)).size).toBe(1);
          expect(Math.max(...boxes.map((box) => box.right))).toBeLessThanOrEqual(width);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          // the chosen day stands in the accent: its tint and its edge, as a chosen value does; the others are framed on
          // the surface in the control's edge
          const look = await chips.evaluateAll((elements) => {
            const probe = document.createElement("span");
            probe.style.cssText = "border: 1px solid var(--k2-blue); background: var(--k2-blue-tint)";
            elements[0]?.parentElement?.append(probe);
            const accent = { background: getComputedStyle(probe).backgroundColor, border: getComputedStyle(probe).borderTopColor };
            probe.remove();
            return [
              accent,
              ...elements.slice(0, 2).map((element) => {
                const style = getComputedStyle(element);
                return { background: style.backgroundColor, border: style.borderTopColor };
              }),
            ];
          });
          const [accent, chosen, other] = look;
          expect(chosen).toEqual(accent);
          expect(other?.background).not.toBe(accent?.background);
          expect(other?.border).not.toBe(accent?.border);
        },
        { width, dark },
      );
    });

test("a time is typed as people write it and applies when the field is left; the end of a day only where it may stand", async () => {
  await withPage(async (page) => {
    await time(page, "Beginn").fill("930");
    await page.keyboard.press("Tab");
    expect(await time(page, "Beginn").inputValue()).toBe("09:30");
    expect(await page.locator('input[type="hidden"][name="start"]').inputValue()).toBe("09:30");

    await time(page, "Ende").fill("24");
    await page.keyboard.press("Enter");
    expect(await time(page, "Ende").inputValue()).toBe("24:00");

    // a start of 24 is no time: the field says so and keeps the time it held
    await time(page, "Beginn").fill("24");
    await page.keyboard.press("Tab");
    expect(await time(page, "Beginn").getAttribute("aria-invalid")).toBe("true");
    expect(await time(page, "Beginn").getAttribute("title")).toBe("Keine Uhrzeit. Schreib sie wie 14:30.");
    expect(await time(page, "Beginn").evaluate((input: HTMLInputElement) => input.validity.customError)).toBe(true);
    expect(await page.locator('input[type="hidden"][name="start"]').inputValue()).toBe("09:30");

    await time(page, "Beginn").fill("14 Uhr");
    await page.keyboard.press("Tab");
    expect(await time(page, "Beginn").getAttribute("aria-invalid")).toBeNull();
    expect(await deeds(page)).toEqual(["start:09:30", "end:24:00", "start:14:00"]);
  });
});

test("Up and Down move a time by a quarter on its grid; only an end reaches 24:00", async () => {
  await withPage(async (page) => {
    await time(page, "Beginn").fill("9:40");
    await time(page, "Beginn").press("ArrowUp");
    expect(await time(page, "Beginn").inputValue()).toBe("09:45");
    await time(page, "Beginn").press("ArrowDown");
    await time(page, "Beginn").press("ArrowDown");
    expect(await time(page, "Beginn").inputValue()).toBe("09:15");

    await time(page, "Beginn").fill("23:45");
    await time(page, "Beginn").press("ArrowUp");
    expect(await time(page, "Beginn").inputValue()).toBe("23:45");
    await time(page, "Ende").fill("23:45");
    await time(page, "Ende").press("ArrowUp");
    expect(await time(page, "Ende").inputValue()).toBe("24:00");
    // an empty field has nothing to move
    await time(page, "Frei").press("ArrowUp");
    expect(await time(page, "Frei").inputValue()).toBe("");
  });
});

test("the days are checkboxes named by their whole words: Tab reaches each, Space and a press choose, the ring shows", async () => {
  for (const width of [1440, 390])
    await withPage(
      async (page) => {
        const group = page.getByRole("group", { name: "Wochentage" });
        const tuesday = group.getByRole("checkbox", { name: "Dienstag" });
        expect(await group.getByRole("checkbox").count()).toBe(7);
        expect(await group.getByRole("checkbox", { name: "Montag" }).isChecked()).toBe(true);
        await tuesday.focus();
        await page.keyboard.press("Space");
        expect(await tuesday.isChecked()).toBe(true);
        await settled(page);
        const ring = await page
          .locator(".k2-choice-chip:nth-child(2) > .k2-chip")
          .evaluate((element) => getComputedStyle(element).boxShadow);
        expect(ring).not.toBe("none");
        await page.locator(".k2-choice-chip", { hasText: "Fr" }).click();
        expect(await group.getByRole("checkbox", { name: "Freitag" }).isChecked()).toBe(true);
        await page.locator(".k2-choice-chip", { hasText: "Mo" }).click();
        expect(await deeds(page)).toEqual(["days:1,2", "days:1,2,5", "days:2,5"]);
      },
      { width },
    );
});

test("a moment is a day and a time side by side under one label, also on the phone; a missing part sends nothing", async () => {
  for (const width of [1440, 390])
    await withPage(
      async (page) => {
        const group = page.getByRole("group", { name: "Von" });
        const day = group.getByRole("textbox", { name: "Tag" });
        const clock = group.getByRole("textbox", { name: "Uhrzeit" });
        expect([await day.inputValue(), await clock.inputValue()]).toEqual(["01.12.2026", "09:30"]);
        // side by side: one line, the day wider than the time, both as high as a field
        const [dayBox, clockBox] = [await day.locator("..").boundingBox(), await clock.locator("..").boundingBox()];
        expect(dayBox?.y).toBe(clockBox?.y);
        expect(dayBox?.height).toBe(width < 768 ? 44 : 36);
        expect(clockBox?.height).toBe(width < 768 ? 44 : 36);
        expect((dayBox?.width ?? 0) > (clockBox?.width ?? 0)).toBe(true);
        expect(await page.locator('input[type="hidden"][name="from"]').inputValue()).toBe("2026-12-01T09:30");

        await clock.fill("1415");
        await page.keyboard.press("Tab");
        await clock.fill("");
        await page.keyboard.press("Tab");
        // the half-typed moment keeps its day; the form gets nothing until both parts are there
        expect(await day.inputValue()).toBe("01.12.2026");
        expect(await page.locator('input[type="hidden"][name="from"]').inputValue()).toBe("");
        await clock.fill("8");
        await page.keyboard.press("Tab");
        expect(await deeds(page)).toEqual(["from:2026-12-01T14:15", "from:", "from:2026-12-01T08:00"]);
      },
      { width },
    );
});
