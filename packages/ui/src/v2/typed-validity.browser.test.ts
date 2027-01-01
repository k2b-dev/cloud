import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { inlineIconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-typed-validity.client";
import { measureV2Layout } from "./testing";

// `onValidityChange` of the typed date and time fields (test/v2-typed-validity.client.tsx): a page that sends without a
// form hears that a field holds text it did not apply, before the click on its button acts. Clicks and taps, in Chromium
// and in WebKit (TEST_BROWSER=webkit), on 10 November 2026.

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
  [client, browser] = await Promise.all([bundleV2Entry("v2-typed-validity.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Pin Date while browser timers and animation frames keep running. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

/** `failing`: a handler of the page throws in this test, so one page error is expected. */
type Options = {
  scene?: "absence" | "shift" | "again" | "saving" | "moments" | "moments-form";
  expires?: string;
  width?: number;
  touch?: boolean;
  failing?: boolean;
};
const withPage = async ({ scene = "absence", expires = "", width = 1440, touch, failing }: Options, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2, hasTouch: touch, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    // setContent writes into this same window, so the pin holds for the fixture.
    await page.evaluate(pinPageClock, Date.parse("2026-11-10T10:00:00.000Z"));
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root" data-scene="${scene}" data-expires="${expires}"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted);
    await settled(page);
    await run(page);
    expect(errors).toHaveLength(failing ? 1 : 0);
  } finally {
    await page.close();
  }
};
const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** What the fields said and the page sent since the last look. */
const heard = (page: Page) => page.evaluate(() => window.__k2Log!.splice(0));
const marked = async (page: Page, name: string) => (await field(page, name).getAttribute("aria-invalid")) === "true";

for (const { width, how } of [
  { width: 1440, how: "click" },
  { width: 390, how: "tap" },
] as const)
  test(`${width} px: a day that does not exist, then a ${how} on the button at once: the page sends nothing until it is right`, async () => {
    await withPage({ width, touch: how === "tap" }, async (page) => {
      await field(page, "Von")[how]();
      await field(page, "Von").fill("31.11.2026");
      expect(await heard(page)).toEqual([]);
      await button(page, "Einreichen")[how]();
      expect(await heard(page)).toEqual(["from right false"]);
      expect(await field(page, "Von").inputValue()).toBe("31.11.2026");
      expect(await marked(page, "Von")).toBe(true);
      await page.getByText("Dieses Datum gibt es nicht.").waitFor();
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await settled(page);
        await page.screenshot({ path: resolve(shots, `invalid-date-${width}.png`) });
      }
      expect((await measureV2Layout(page)).problems).toEqual([]);

      // again without a change: still nothing, and the page hears nothing twice
      await button(page, "Einreichen")[how]();
      expect(await heard(page)).toEqual([]);

      await field(page, "Von").fill("30.11.2026");
      await button(page, "Einreichen")[how]();
      expect(await heard(page)).toEqual(["from right true", "from 2026-11-30", "sent 2026-11-30 2026-11-20"]);
      expect(await marked(page, "Von")).toBe(false);
    });
  }, 30_000);

test("two fields of one period: each says it for itself, Enter says it at once, and an emptied field is right", async () => {
  await withPage({}, async (page) => {
    await field(page, "Von").fill("99");
    await field(page, "Von").press("Enter");
    expect(await heard(page)).toEqual(["from right false"]);
    await field(page, "Bis").fill("morgens");
    await button(page, "Einreichen").click();
    expect(await heard(page)).toEqual(["until right false"]);
    await field(page, "Von").fill("3.11.2026");
    await button(page, "Einreichen").click();
    // the other one still holds text that is no date
    expect(await heard(page)).toEqual(["from right true", "from 2026-11-03"]);
    // required and empty: the page hears it as a value, as before
    await field(page, "Bis").fill("");
    await button(page, "Einreichen").click();
    expect(await heard(page)).toEqual(["until right true", "until empty", "sent 2026-11-03 "]);
  });
}, 30_000);

test("a day from the calendar and a value from the page both take the place of text that is no date", async () => {
  await withPage({}, async (page) => {
    await field(page, "Von").fill("31.11.2026");
    await page.getByRole("button", { name: "Kalender öffnen" }).first().click();
    expect(await heard(page)).toEqual(["from right false"]);
    await page.locator(".k2-cal-day").filter({ hasText: /^16$/ }).first().click();
    expect(await heard(page)).toEqual(["from right true", "from 2026-11-16"]);
    expect(await field(page, "Von").inputValue()).toBe("16.11.2026");

    await field(page, "Von").fill("31.11.2026");
    await button(page, "Ab Dezember").click();
    expect(await heard(page)).toEqual(["from right false", "from right true"]);
    expect(await field(page, "Von").inputValue()).toBe("01.12.2026");
    expect(await marked(page, "Von")).toBe(false);
    await button(page, "Einreichen").click();
    expect(await heard(page)).toEqual(["sent 2026-12-01 2026-11-20"]);
  });
}, 30_000);

test("a time: wrong text, an arrow key that mends it, and a disabled field, which is right", async () => {
  await withPage({ scene: "shift" }, async (page) => {
    await field(page, "Beginn").fill("25:00");
    await button(page, "Ganzer Tag").click();
    // left with text that is no time, and then disabled
    expect(await heard(page)).toEqual(["start right false", "start right true"]);
    await button(page, "Ganzer Tag").click();
    // enabled again it still holds that text
    expect(await heard(page)).toEqual(["start right false"]);
    expect(await marked(page, "Beginn")).toBe(true);
    await field(page, "Beginn").press("ArrowUp");
    expect(await heard(page)).toEqual(["start right true", "start 09:15"]);
  });
}, 30_000);

test("a day with a time is right when both parts are, and a part that is missing is not wrong", async () => {
  await withPage({ scene: "shift" }, async (page) => {
    const pair = page.getByRole("group", { name: "Übergabe" });
    const day = pair.getByRole("textbox").first();
    const time = pair.getByRole("textbox").last();
    await day.fill("31.11.2026");
    await time.fill("99");
    await time.press("Enter");
    expect(await heard(page)).toEqual(["moment right false"]);
    await day.fill("30.11.2026");
    await day.press("Enter");
    // the time is still wrong; the value holds the time from before
    expect(await heard(page)).toEqual(["moment 2026-11-30T09:30"]);
    await time.fill("");
    await time.press("Enter");
    expect(await heard(page)).toEqual(["moment right true", "moment empty"]);

    await day.fill("nie");
    await button(page, "Übergabe verschieben").click();
    expect(await heard(page)).toEqual(["moment right false", "moment right true"]);
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["01.12.2026", "14:00"]);
  });
}, 30_000);

test("a field that goes away with wrong text says it is right, once, and a page that answers keeps the typed text", async () => {
  await withPage({ scene: "shift" }, async (page) => {
    const pair = page.getByRole("group", { name: "Erinnern am" });
    await pair.getByRole("textbox").first().fill("31.11.2026");
    await pair.getByRole("textbox").last().fill("99");
    await button(page, "Erinnerung").click();
    expect(await heard(page)).toEqual(["reminder right false", "reminder right true"]);

    await field(page, "Stichtag").fill("31.11.2026");
    await field(page, "Stichtag").press("Enter");
    expect(await heard(page)).toEqual(["together right false"]);
    expect(await field(page, "Stichtag").inputValue()).toBe("31.11.2026");
    expect(await marked(page, "Stichtag")).toBe(true);
  });
}, 30_000);

test("a time beside a day that is no date never takes today: the typed day waits to be corrected", async () => {
  await withPage({ scene: "shift" }, async (page) => {
    const pair = page.getByRole("group", { name: "Fällig" });
    const day = pair.getByRole("textbox").first();
    const time = pair.getByRole("textbox").last();
    await day.fill("31.11.2026");
    await time.fill("10");
    await time.press("Enter");
    expect(await day.inputValue()).toBe("31.11.2026");
    expect(await heard(page)).toEqual(["due right false", "due empty"]);
    await day.fill("30.11.2026");
    await day.press("Enter");
    expect(await heard(page)).toEqual(["due right true", "due 2026-11-30T10:00"]);

    // emptied instead, the day takes the time with it, as a day that was right does
    await day.fill("");
    await day.press("Enter");
    await day.fill("nie");
    await time.fill("11");
    await time.press("Enter");
    await day.fill("");
    await day.press("Enter");
    expect((await heard(page)).at(-1)).toBe("due empty");
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["", ""]);
    // without a day, a time still takes today
    await time.fill("12");
    await time.press("Enter");
    expect(await heard(page)).toEqual(["due 2026-11-10T12:00"]);
  });
}, 30_000);

test("a page that reads the closed entry when the field goes away still closes it", async () => {
  await withPage({ scene: "shift", failing: true }, async (page) => {
    await field(page, "Eintrag vom").fill("31.11.2026");
    await button(page, "Eintrag schließen").click();
    await field(page, "Eintrag vom").waitFor({ state: "detached" });
    expect(await heard(page)).toEqual(["E-1 right false"]);
  });
}, 30_000);

test("a quick value takes the place of refused text, also when it is the day the page already holds", async () => {
  for (const { width, how } of [
    { width: 1440, how: "click" },
    { width: 390, how: "tap" },
  ] as const)
    await withPage({ scene: "again", width, touch: how === "tap" }, async (page) => {
      const quick = (name: string, day: string) => page.locator(".k2-field").filter({ hasText: name }).getByRole("button", { name: day });
      await field(page, "Fällig").fill("31.11.2026");
      await quick("Fällig", "Heiligabend")[how]();
      expect(await heard(page)).toEqual(["due right false", "due right true"]);
      expect(await field(page, "Fällig").inputValue()).toBe("24.12.2026");
      expect(await marked(page, "Fällig")).toBe(false);

      // a day with a time: the refused day and the refused time both give way to what the page holds
      const pair = page.getByRole("group", { name: "Beginn" });
      const [day, time] = [pair.getByRole("textbox").first(), pair.getByRole("textbox").last()];
      await day.fill("31.11.2026");
      await time.fill("99");
      await quick("Beginn", "Heiligabend")[how]();
      expect(await heard(page)).toEqual(["start right false", "start right true"]);
      expect([await day.inputValue(), await time.inputValue()]).toEqual(["24.12.2026", "09:30"]);
      // another day is taken as before
      await day.fill("31.11.2026");
      await quick("Beginn", "Silvester")[how]();
      expect(await heard(page)).toEqual(["start right false", "start right true"]);
      expect([await day.inputValue(), await time.inputValue()]).toEqual(["31.12.2026", "09:30"]);
    });
}, 30_000);

test("a button of the page brings back the value a field holds with the field's `reset`", async () => {
  await withPage({ scene: "again" }, async (page) => {
    const pair = page.getByRole("group", { name: "Abholung" });
    const [day, time] = [pair.getByRole("textbox").first(), pair.getByRole("textbox").last()];
    const shown = async () => [
      await field(page, "Liefertag").inputValue(),
      await field(page, "Uhrzeit ab").inputValue(),
      await day.inputValue(),
      await time.inputValue(),
    ];
    const stored = ["24.12.2026", "09:00", "24.12.2026", "14:00"];
    // with nothing refused it changes nothing, and the page hears nothing
    await button(page, "Verwerfen").click();
    expect(await heard(page)).toEqual([]);
    expect(await shown()).toEqual(stored);

    await field(page, "Liefertag").fill("31.11.2026");
    await field(page, "Uhrzeit ab").fill("25:00");
    await day.fill("nie");
    await time.fill("99");
    await time.press("Enter");
    expect(await heard(page)).toEqual(["day right false", "time right false", "moment right false"]);
    await button(page, "Verwerfen").click();
    expect(await heard(page)).toEqual(["day right true", "time right true", "moment right true"]);
    expect(await shown()).toEqual(stored);
    expect([await marked(page, "Liefertag"), await marked(page, "Uhrzeit ab")]).toEqual([false, false]);
    expect(await pair.locator('[aria-invalid="true"]').count()).toBe(0);

    // a day without its time is "" for the page, so clearing it sets the "" the page already holds
    await time.fill("");
    await time.press("Enter");
    expect(await heard(page)).toEqual(["moment empty"]);
    await button(page, "Abholung leeren").click();
    expect([await day.inputValue(), await time.inputValue()]).toEqual(["", ""]);
  });
}, 30_000);

// `createTypedFields`: the button asks the fields itself, and each field says why it refuses its text.

const noDate = "Kein gültiges Datum. Bitte im Kalenderformat eingeben, etwa 24.11.2026.";
const noTime = "Keine gültige Uhrzeit. Beispiel: 14:30.";
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLInputElement).value);
const top = async (page: Page, name: string) => (await button(page, name).boundingBox())!.y;

for (const { width, how } of [
  { width: 1440, how: "click" },
  { width: 390, how: "tap" },
] as const)
  for (const { expires, before } of [
    { expires: "", before: "an empty field" },
    { expires: "2027-01-31", before: "an earlier date" },
  ])
    test(`${width} px, ${before}: a ${how} on the button saves nothing until the typed date is one`, async () => {
      await withPage({ scene: "saving", expires, width, touch: how === "tap" }, async (page) => {
        const line = page.locator(".k2-field").filter({ hasText: "Läuft ab" }).locator(".k2-field-message");
        await field(page, "Läuft ab").fill("31.11.2026");
        await button(page, "Speichern")[how]();
        expect(await heard(page)).toEqual(["nothing saved"]);
        expect(await line.innerText()).toBe(noDate);
        expect(await line.getAttribute("role")).toBe("alert");
        expect(await focused(page)).toBe("31.11.2026");
        expect(await field(page, "Läuft ab").getAttribute("aria-describedby")).toBe(await line.getAttribute("id"));
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await settled(page);
          await page.screenshot({ path: resolve(shots, `refused-date-${width}.png`) });
        }
        expect((await measureV2Layout(page)).problems).toEqual([]);

        // the words leave with the correction, but the button waits where it is for the press that follows
        const place = await top(page, "Speichern");
        await field(page, "Läuft ab").fill("30.11.2026");
        await field(page, "Läuft ab").press("Tab");
        expect(await line.innerText()).toBe("");
        expect(await line.getAttribute("role")).toBeNull();
        await settled(page);
        expect(await top(page, "Speichern")).toBe(place);
        await field(page, "Läuft ab").fill("29.11.2026");
        await button(page, "Speichern")[how]();
        expect(await heard(page)).toEqual(["saved - 2026-11-29 2026-11-02T09:30 08:00"]);
        // asked again, the field gives the room back
        expect(await line.count()).toBe(0);

        // emptied, it says "no date" and is no mistake
        await field(page, "Läuft ab").fill("");
        await button(page, "Speichern")[how]();
        expect(await heard(page)).toEqual(["saved - never 2026-11-02T09:30 08:00"]);
      });
    }, 30_000);

test("a shortcut that saves while the text is still being typed refuses it, and takes a date with it", async () => {
  await withPage({ scene: "saving", expires: "2027-01-31" }, async (page) => {
    await field(page, "Läuft ab").fill("31.11.2026");
    await field(page, "Läuft ab").press("Control+s");
    expect(await heard(page)).toEqual(["nothing saved"]);
    await page.getByText(noDate).waitFor();
    await field(page, "Läuft ab").fill("30.11.2026");
    await field(page, "Läuft ab").press("Control+s");
    expect(await heard(page)).toEqual(["saved - 2026-11-30 2026-11-02T09:30 08:00"]);
    // refused, then typed again as what the field still holds
    for (const [name, wrong, held] of [
      ["Läuft ab", "31.11.2026", "30.11.2026"],
      ["Weckzeit", "25:00", "08:00"],
    ] as const) {
      await field(page, name).fill(wrong);
      await field(page, name).press("Control+s");
      expect(await heard(page)).toEqual(["nothing saved"]);
      await field(page, name).fill(held);
      await field(page, name).press("Control+s");
      expect(await heard(page)).toEqual(["saved - 2026-11-30 2026-11-02T09:30 08:00"]);
      expect(await field(page, name).getAttribute("aria-invalid")).toBeNull();
    }
  });
}, 30_000);

test("several refused fields: each says why, the first on the page has the focus, and a right part stays unmarked", async () => {
  await withPage({ scene: "saving" }, async (page) => {
    // this field comes to the page last and stands first
    await button(page, "Beginn").click();
    const pair = page.getByRole("group", { name: "Übergabe" });
    const [day, time] = [pair.getByRole("textbox").first(), pair.getByRole("textbox").last()];
    const line = page.locator(".k2-field").filter({ hasText: "Übergabe" }).locator(".k2-field-message");
    await day.fill("31.11.2026");
    await field(page, "Gilt ab").fill("nie");
    await button(page, "Speichern").click();
    expect(await heard(page)).toEqual(["nothing saved"]);
    expect(await focused(page)).toBe("nie");
    expect(await page.getByText(noDate).count()).toBe(2);
    expect([await day.getAttribute("aria-invalid"), await time.getAttribute("aria-invalid")]).toEqual(["true", null]);

    // a field that went away takes its text along; of a day with a time each part says its own words
    await button(page, "Beginn").click();
    await time.fill("99");
    await button(page, "Speichern").click();
    expect(await focused(page)).toBe("31.11.2026");
    expect(await line.innerText()).toBe(noDate);
    await settled(page);
    const height = (await line.boundingBox())!.height;
    await day.fill("30.11.2026");
    await day.press("Enter");
    expect(await line.innerText()).toBe(noTime);
    await button(page, "Speichern").click();
    expect(await focused(page)).toBe("99");
    await time.fill("10");
    await time.press("Enter");
    // the hint is back in its place, and the line keeps its height
    expect(await line.innerText()).toBe("Der Zugang gilt ab diesem Moment.");
    await settled(page);
    expect((await line.boundingBox())!.height).toBe(height);
    await button(page, "Speichern").click();
    expect(await heard(page)).toEqual(["nothing saved", "nothing saved", "saved - never 2026-11-30T10:00 08:00"]);
  });
}, 30_000);

test("a control without a Field has the browser say why, and takes the focus", async () => {
  await withPage({ scene: "saving" }, async (page) => {
    await field(page, "Weckzeit").fill("25:00");
    await page.evaluate(() => {
      const say = HTMLInputElement.prototype.reportValidity;
      HTMLInputElement.prototype.reportValidity = function (this: HTMLInputElement) {
        window.__k2Log!.push(`browser: ${this.validationMessage}`);
        return say.call(this);
      };
    });
    await button(page, "Speichern").click();
    expect(await heard(page)).toEqual([`browser: ${noTime}`, "nothing saved"]);
    expect(await focused(page)).toBe("25:00");
    await field(page, "Weckzeit").fill("7");
    // Playwright's WebKit draws the browser's words into the page, over the button, so the key presses it
    await button(page, "Speichern").press("Enter");
    expect(await heard(page)).toEqual(["saved - never 2026-11-02T09:30 07:00"]);
  });
}, 30_000);

// A day without its time, or a time without its day, is no moment and also not "no moment": a save must not take it.

const timeMissing = "Bitte auch eine Uhrzeit eingeben.";
const dayMissing = "Bitte auch einen Tag eingeben.";
const moment = (page: Page, name: string) => {
  const pair = page.getByRole("group", { name, exact: true });
  const [day, time] = [pair.getByRole("textbox").first(), pair.getByRole("textbox").last()];
  return {
    day,
    time,
    line: page.locator(".k2-field").filter({ hasText: name }).locator(".k2-field-message"),
    /** Types both parts and leaves the field; "" empties a part. */
    fill: async (nextDay: string, nextTime: string) => {
      await day.fill(nextDay);
      await time.fill(nextTime);
      await time.press("Tab");
    },
    marks: async () => [await day.getAttribute("aria-invalid"), await time.getAttribute("aria-invalid")],
    focus: async () =>
      (await day.evaluate((input) => input === document.activeElement))
        ? "day"
        : (await time.evaluate((input) => input === document.activeElement))
          ? "time"
          : "elsewhere",
  };
};

for (const { width, how } of [
  { width: 1440, how: "click" },
  { width: 390, how: "tap" },
] as const)
  for (const { expires, before } of [
    { expires: "", before: "an empty field" },
    { expires: "2027-01-31T08:00", before: "an earlier moment" },
  ])
    test(`${width} px, ${before}: a ${how} on the button saves no half moment, and the field asks for the other part`, async () => {
      await withPage({ scene: "moments", expires, width, touch: how === "tap" }, async (page) => {
        const start = moment(page, "Beginn");
        for (const { day, time, words, missing } of [
          { day: "30.11.2026", time: "", words: timeMissing, missing: "time" },
          { day: "", time: "09:30", words: dayMissing, missing: "day" },
        ]) {
          await start.fill(day, time);
          // nothing is wrong yet while someone types
          expect(await start.line.count()).toBe(0);
          expect(await start.marks()).toEqual([null, null]);
          await button(page, "Speichern")[how]();
          expect(await heard(page)).toEqual(["nothing saved"]);
          expect(await start.line.innerText()).toBe(words);
          expect(await start.line.getAttribute("role")).toBe("alert");
          expect(await start.focus()).toBe(missing);
          expect(await start.marks()).toEqual([missing === "day" ? "true" : null, missing === "time" ? "true" : null]);
          expect([await start.day.inputValue(), await start.time.inputValue()]).toEqual([day, time]);
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await settled(page);
            await page.screenshot({ path: resolve(shots, `half-moment-${missing}-${width}.png`) });
          }
          expect((await measureV2Layout(page)).problems).toEqual([]);

          // the words leave with the other part, and the button waits where it is
          const place = await top(page, "Speichern");
          await start.fill("30.11.2026", "09:30");
          expect(await start.line.innerText()).toBe("");
          expect(await start.marks()).toEqual([null, null]);
          await settled(page);
          expect(await top(page, "Speichern")).toBe(place);
          await button(page, "Speichern")[how]();
          expect(await heard(page)).toEqual(["saved 2026-11-30T09:30 none none"]);
          expect(await start.line.count()).toBe(0);
        }

        // both parts empty say "no moment" and are no mistake
        await start.fill("", "");
        await button(page, "Speichern")[how]();
        expect(await heard(page)).toEqual(["saved none none none"]);
        expect(await start.line.count()).toBe(0);
      });
    }, 30_000);

test("text that is none comes before the part that is missing, and neither is said again before the next save", async () => {
  await withPage({ scene: "moments", expires: "2027-01-31T08:00" }, async (page) => {
    const start = moment(page, "Beginn");
    const save = button(page, "Speichern");
    for (const { wrong, words, marked: part, mended, missing } of [
      { wrong: ["31.11.2026", ""], words: noDate, marked: "day", mended: ["30.11.2026", ""], missing: timeMissing },
      { wrong: ["", "99"], words: noTime, marked: "time", mended: ["", "10"], missing: dayMissing },
    ] as const) {
      await start.fill(wrong[0], wrong[1]);
      await save.click();
      expect(await start.line.innerText()).toBe(words);
      expect(await start.focus()).toBe(part);
      expect(await start.marks()).toEqual([part === "day" ? "true" : null, part === "time" ? "true" : null]);
      // corrected, the field waits for the next save before it asks for the other part
      await start.fill(mended[0], mended[1]);
      expect(await start.line.innerText()).toBe("");
      expect(await start.marks()).toEqual([null, null]);
      await save.click();
      expect(await start.line.innerText()).toBe(missing);
      // emptied and typed anew, it is as quiet as at first
      await start.fill("", "");
      await start.fill(mended[0], mended[1]);
      expect(await start.line.innerText()).toBe("");
      expect(await start.marks()).toEqual([null, null]);
    }
    expect((await heard(page)).filter((entry) => entry !== "nothing saved")).toEqual([
      "start right false",
      "start right true",
      "start right false",
      "start right true",
    ]);
  });
}, 30_000);

test("a shortcut that saves reads the part that was just emptied, and a deadline takes a day without a time", async () => {
  await withPage({ scene: "moments", expires: "2027-01-31T08:00" }, async (page) => {
    const start = moment(page, "Beginn");
    await start.time.fill("");
    await start.time.press("Control+s");
    expect(await heard(page)).toEqual(["nothing saved"]);
    expect(await start.line.innerText()).toBe(timeMissing);
    await start.time.fill("9");
    await start.time.press("Control+s");
    expect(await heard(page)).toEqual(["saved 2027-01-31T09:00 none none"]);

    await moment(page, "Fällig").day.fill("30.11.2026");
    await button(page, "Speichern").click();
    expect(await heard(page)).toEqual(["saved 2027-01-31T09:00 2026-11-30 none"]);
  });
}, 30_000);

test("without a Field the browser asks for the missing part", async () => {
  await withPage({ scene: "moments" }, async (page) => {
    const end = moment(page, "Ende");
    await end.day.fill("30.11.2026");
    await page.evaluate(() => {
      const say = HTMLInputElement.prototype.reportValidity;
      HTMLInputElement.prototype.reportValidity = function (this: HTMLInputElement) {
        window.__k2Log!.push(`browser: ${this.validationMessage}`);
        return say.call(this);
      };
    });
    await button(page, "Speichern").click();
    expect(await heard(page)).toEqual([`browser: ${timeMissing}`, "nothing saved"]);
    expect(await end.focus()).toBe("time");
  });
}, 30_000);

for (const { expires, before } of [
  { expires: "", before: "an empty field" },
  { expires: "2027-01-31T08:00", before: "an earlier moment" },
  // a page that hands over a day alone shows half a moment from the start
  { expires: "2027-01-31", before: "a day alone" },
])
  test(`${before}: the browser sends no form with half a moment`, async () => {
    await withPage({ scene: "moments-form", expires }, async (page) => {
      const start = moment(page, "Beginn");
      const send = button(page, "Speichern");
      const asks = (part: "day" | "time") => start[part].evaluate((input) => (input as HTMLInputElement).validationMessage);
      if (expires.length === 10) {
        await send.click();
        expect(await heard(page)).toEqual([]);
        expect(await start.focus()).toBe("time");
        expect(await asks("time")).toBe(timeMissing);
      }
      for (const { day, time, words, missing } of [
        { day: "30.11.2026", time: "", words: timeMissing, missing: "time" },
        { day: "", time: "09:30", words: dayMissing, missing: "day" },
      ] as const) {
        await start.fill(day, time);
        expect(await start.marks()).toEqual([null, null]);
        // Playwright's WebKit draws the browser's words into the page, over the button, so the key presses it
        await send.press("Enter");
        expect(await heard(page)).toEqual([]);
        expect(await start.focus()).toBe(missing);
        expect(await asks(missing)).toBe(words);
      }
      await start.fill("30.11.2026", "09:30");
      await send.press("Enter");
      expect(await heard(page)).toEqual(["sent 2026-11-30T09:30 none none"]);
      await start.fill("", "");
      await send.press("Enter");
      expect(await heard(page)).toEqual(["sent none none none"]);
    });
  }, 30_000);

// `pending()`: the page counts what a field has not handed over as an unsaved change (#6693).

/** The answers of `pending()` since the last look. */
const pending = (page: Page, which: "all" | "end" = "all") => page.evaluate((which) => window.__k2Pending![which].splice(0), which);

test("pending: text counts from the first key until the page has it, without a gap; refused text keeps counting", async () => {
  await withPage({ scene: "saving", expires: "2026-11-20" }, async (page) => {
    for (const { name, wrong, right, held, sent } of [
      { name: "Läuft ab", wrong: "31.11.2026", right: "30.11.2026", held: "30.11.2026", sent: "2026-11-30" },
      { name: "Weckzeit", wrong: "99", right: "7", held: "07:00", sent: "07:00" },
    ]) {
      await pending(page);
      await field(page, name).fill(wrong);
      expect(await pending(page)).toEqual([true]);
      await field(page, name).press("Tab");
      await field(page, name).fill(right);
      // leaving the field with refused text and typing again are no moment without unsaved text
      expect(await pending(page)).toEqual([]);
      await field(page, name).press("Tab");
      expect(await pending(page)).toEqual([false]);
      expect(await field(page, name).inputValue()).toBe(held);
      await button(page, "Speichern").click();
      expect((await heard(page))[0]).toContain(sent);
      // typed back to what the field holds: nothing is unsaved
      await field(page, name).fill(wrong);
      await field(page, name).fill(held);
      expect(await pending(page)).toEqual([true, false]);
      await field(page, name).press("Tab");
      expect(await pending(page)).toEqual([]);
    }
    // a field that goes away takes its text along
    await button(page, "Beginn").click();
    await field(page, "Gilt ab").fill("nie");
    expect(await pending(page)).toEqual([true]);
    await button(page, "Beginn").click();
    expect(await pending(page)).toEqual([false]);
  });
}, 30_000);

test("pending: a day without its time counts until the time is there, by the name of its fields too", async () => {
  await withPage({ scene: "moments" }, async (page) => {
    const [start, due, end] = [moment(page, "Beginn"), moment(page, "Fällig"), moment(page, "Ende")];
    expect([await pending(page), await pending(page, "end")]).toEqual([[false], [false]]);
    await start.day.fill("30.11.2026");
    await start.day.press("Tab");
    expect(await pending(page)).toEqual([true]);
    await start.time.fill("9");
    await start.time.press("Tab");
    expect(await pending(page)).toEqual([false]);

    // of a deadline a day alone is a value
    await due.day.fill("30.11.2026");
    await due.day.press("Tab");
    expect(await pending(page)).toEqual([true, false]);
    expect(await pending(page, "end")).toEqual([]);

    await end.time.fill("10:15");
    await end.time.press("Tab");
    expect([await pending(page), await pending(page, "end")]).toEqual([[true], [true]]);
    await end.time.fill("");
    await end.time.press("Tab");
    expect([await pending(page), await pending(page, "end")]).toEqual([[false], [false]]);
  });
}, 30_000);
