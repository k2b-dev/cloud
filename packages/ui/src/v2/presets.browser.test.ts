import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-presets.demo";

// Quick values under a control, a moment whose time may stay open and choices as chips in a real engine with v2.css, at
// 1440 and 390, light and dark. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.K2B_UI_SHOTS;
const dist = resolve(import.meta.dir, "../../dist");
const now = Date.parse("2027-01-06T08:20:00Z");

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-presets"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, options: { width?: number; dark?: boolean } = {}) => {
  const width = options.width ?? 1440;
  const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "Europe/Berlin" });
  page.setDefaultTimeout(3000);
  await page.addInitScript((at: number) => {
    const Real = Date;
    window.Date = new Proxy(Real, {
      construct: (target, args) => new target(...((args.length > 0 ? args : [at]) as [number])),
      get: (target, key) => (key === "now" ? () => at : Reflect.get(target, key)),
    });
  }, now);
  const errors = pageErrors(page);
  try {
    const html = `<!doctype html><html lang="de"${options.dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`;
    await page.route("http://k2-presets.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
      return route.fulfill({ path: resolve(dist, `.${path}`) });
    });
    await page.goto("http://k2-presets.test/");
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `presets-${width}-${options.dark ? "dark" : "light"}.png`) });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const deeds = (page: Page) => page.evaluate(() => window.__deeds ?? []);

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`metrics at ${width}${dark ? " dark" : ""}: quick values stand 8 px under their control, and a message after them moves nothing above it`, async () => {
      await withPage(
        async (page) => {
          const estimate = page.locator(".k2-field", { hasText: "Schätzung" }).last();
          const control = (await estimate.locator(".k2-input").boundingBox())!;
          const row = (await estimate.locator(".k2-presets-row").boundingBox())!;
          expect(row.y - (control.y + control.height)).toBe(8);
          expect(row.height).toBe(width < 1024 ? 36 : 28);
          // the controls beside and above the message; what stands below it makes room
          const above = () =>
            page
              .locator(".k2-dialog .k2-input, .k2-dialog .k2-preset, .k2-dialog .k2-chip")
              .evaluateAll((all) => all.map((each) => each.getBoundingClientRect().y));
          const before = (await above()).filter((y) => y <= row.y);
          await estimate.getByRole("spinbutton").fill("");
          const message = estimate.getByRole("alert");
          await message.waitFor();
          // the new line moves the dialog as a whole: it stands still first, and both edges are read at one moment
          await settled(page);
          const gap = await estimate.evaluate(
            (field) =>
              field.querySelector("[role=alert]")!.getBoundingClientRect().top -
              field.querySelector(".k2-presets-row")!.getBoundingClientRect().bottom,
          );
          expect(gap).toBe(6);
          const after = (await above()).slice(0, before.length);
          const moved = new Set(after.map((y, index) => Math.round((y - before[index]!) * 100) / 100));
          expect(moved.size).toBe(1);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          await estimate.getByRole("button", { name: "2 Std." }).click();
          expect(await estimate.getByRole("spinbutton").inputValue()).toBe("120");
          expect(await estimate.getByRole("alert").count()).toBe(0);
        },
        { width, dark },
      );
    }, 30_000);

for (const width of [1440, 390, 320])
  test(`the days of a week fill their column on one line at ${width}, each as wide as the others`, async () => {
    await withPage(
      async (page) => {
        // the Field and its Choice are both named by the label
        const group = page.getByRole("group", { name: "Wochentage" }).last();
        const field = (await group.boundingBox())!;
        const chips = await group.locator(".k2-chip").evaluateAll((all) =>
          all.map((chip) => {
            const { x, y, width: wide, height } = chip.getBoundingClientRect();
            return { x, y, wide, height, cut: chip.scrollWidth > chip.clientWidth };
          }),
        );
        expect(chips.length).toBe(7);
        expect(new Set(chips.map((chip) => chip.y)).size).toBe(1);
        for (const chip of chips) {
          expect(chip.height).toBe(36);
          expect(chip.cut).toBe(false);
          expect(Math.abs(chip.wide - chips[0]!.wide)).toBeLessThan(0.1);
        }
        expect(Math.abs(chips[0]!.x - field.x)).toBeLessThan(0.1);
        expect(Math.abs(chips[6]!.x + chips[6]!.wide - (field.x + field.width))).toBeLessThan(0.1);
        await group.getByRole("checkbox", { name: "Dienstag" }).focus();
        await page.keyboard.press("Space");
        expect(
          await group.getByRole("checkbox", { checked: true }).evaluateAll((all) => all.map((box) => (box as HTMLInputElement).value)),
        ).toEqual(["DI", "DO"]);
      },
      { width },
    );
  }, 30_000);

test("one press fills the control and marks the value; typing another one takes the mark away; the group has its name", async () => {
  await withPage(async (page) => {
    const group = page.getByRole("group", { name: "Schätzung", exact: true });
    const pressed = () => group.locator('[aria-pressed="true"]').allTextContents();
    expect(await pressed()).toEqual(["1 Std."]);
    await group.getByRole("button", { name: "30 Min." }).click();
    expect(await page.getByRole("spinbutton", { name: "Schätzung" }).inputValue()).toBe("30");
    expect(await pressed()).toEqual(["30 Min."]);
    await page.getByRole("spinbutton", { name: "Schätzung" }).fill("45");
    expect(await pressed()).toEqual([]);
  });
}, 30_000);

test("a time may stay open: the day alone is a value, a time without a day takes today, and no day clears both", async () => {
  await withPage(async (page) => {
    const day = page.getByRole("textbox", { name: "Tag", exact: true });
    const time = page.getByRole("textbox", { name: "Uhrzeit", exact: true });
    expect(await time.getAttribute("placeholder")).toBe("Uhrzeit");
    await page.getByRole("button", { name: "Morgen" }).click();
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["07.01.2027", ""]);
    await time.fill("1430");
    await page.keyboard.press("Tab");
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["07.01.2027", "14:30"]);
    // another day keeps the time
    await page.getByRole("button", { name: "Heute" }).click();
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["06.01.2027", "14:30"]);
    await time.fill("");
    await page.keyboard.press("Tab");
    expect(await day.inputValue()).toBe("06.01.2027");
    await day.fill("");
    await page.keyboard.press("Tab");
    await time.fill("9");
    await page.keyboard.press("Tab");
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["06.01.2027", "09:00"]);
    await day.fill("");
    await page.keyboard.press("Tab");
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["", ""]);
    expect(await deeds(page)).toEqual([
      "due:2027-01-07",
      "due:2027-01-07T14:30",
      "due:2027-01-06T14:30",
      "due:2027-01-06",
      "due:",
      "due:2027-01-06T09:00",
      "due:",
    ]);
  });
}, 30_000);

test("one choice as a row of chips stays a group of points: the arrows move it, a press takes it", async () => {
  await withPage(async (page) => {
    const group = page.getByRole("radiogroup", { name: "Vorlage" });
    expect(await group.getByRole("radio", { name: "Leer" }).isChecked()).toBe(true);
    const chips = await group.locator(".k2-chip").evaluateAll((all) => all.map((chip) => chip.getBoundingClientRect().height));
    expect(chips).toEqual([36, 36, 36]);
    await group.getByRole("radio", { name: "Leer" }).focus();
    await page.keyboard.press("ArrowRight");
    expect(await group.getByRole("radio", { name: "Prüfung" }).isChecked()).toBe(true);
    await group.locator(".k2-choice-chip", { hasText: "Rückruf" }).click();
    expect(await group.locator("[data-pressed]").allTextContents()).toEqual(["Rückruf"]);
    expect(await deeds(page)).toEqual(["template:check", "template:call"]);
  });
}, 30_000);
