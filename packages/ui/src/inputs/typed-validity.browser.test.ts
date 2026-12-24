import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";

// `onValidityChange` of `DatePicker`, `DateRangePicker` and `TimeInput`: the page hears that a field refuses its text
// before the click on a button acts. The date field of `prompts.form` listens itself. The shipped browser build, with
// clicks and taps, in Chromium and in WebKit (TEST_BROWSER=webkit), on 2 November 2026.
const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
// Lives only in memory; its path makes bare imports resolve from this package.
const entry = resolve(import.meta.dir, "typed-validity.fixture.ts");
const fixture = `
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { createComponent, render } from "solid-js/web";
import { Button, createTypedFields, DatePicker, DateRangePicker, prompts, TimeInput } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};

const dateConfig = { timeZone: "UTC", locale: "de-DE" };
window.heard = [];
const log = (entry) => window.heard.push(entry);
const typed = (name, start) => {
  const [value, setValue] = createSignal(start);
  const [right, setRight] = createSignal(true);
  return {
    value, setValue, right,
    props: {
      value,
      onValueChange: (next) => { log(name + " " + JSON.stringify(next)); setValue(next); },
      onValidityChange: (next) => { log(name + " right " + next); setRight(next); },
    },
  };
};
const day = typed("day", "2026-11-11");
const span = typed("span", { start: "2026-11-02", end: "2026-11-06" });
const start = typed("start", "09:00");
const [locked, setLocked] = createSignal(false);
const [shown, setShown] = createSignal(true);
// The values and the words in one object: every answer of the page hands the same values back.
const [together, setTogether] = createSignal({ date: "2026-11-11", span: { start: "2026-11-02", end: "2026-11-06" }, time: "09:00", right: true });
const answer = (right) => { log("together right " + right); setTogether({ ...together(), span: { ...together().span }, right }); };
// Each limit is the other field's value.
const from = typed("from", "2026-11-10");
const until = typed("until", "2026-11-20");
const opens = typed("opens", "10:00");
const closes = typed("closes", "12:00");
const stay = typed("stay", { start: "2026-11-11", end: "2026-11-12" });
// The same without listening: as pages have it today.
const [plain, setPlain] = createSignal({ date: "2026-11-11", note: 0 });

render(
  () => [
    // above the fields: the line under a field that refuses its text moves what stands below it
    createComponent(Button, { children: "Senden", onClick: () => { if (day.right() && span.right() && start.right()) log("sent"); } }),
    createComponent(Button, { children: "Vorgaben", onClick: () => { day.setValue("2026-11-20"); span.setValue({ start: "2026-11-09", end: "2026-11-13" }); start.setValue("08:00"); } }),
    createComponent(Button, { children: "Sperren", onClick: () => setLocked(!locked()) }),
    createComponent(Button, { children: "Ausblenden", onClick: () => setShown(false) }),
    createComponent(DatePicker, { label: "Tag", required: true, min: "2026-11-02", max: "2026-11-30", dateConfig, ...day.props }),
    createComponent(DateRangePicker, { label: "Zeitraum", dateConfig, ...span.props }),
    createComponent(Show, {
      get when() { return shown(); },
      get children() {
        return createComponent(TimeInput, { label: "Beginn", min: "06:00", max: "22:00", get disabled() { return locked(); }, ...start.props });
      },
    }),
    createComponent(DatePicker, { label: "Gemeinsamer Tag", dateConfig, value: () => together().date, onValidityChange: answer }),
    createComponent(DateRangePicker, { label: "Gemeinsame Tage", dateConfig, value: () => together().span, onValidityChange: answer }),
    createComponent(TimeInput, { label: "Gemeinsame Zeit", value: () => together().time, onValidityChange: answer }),
    createComponent(DatePicker, { label: "Von", dateConfig, ...from.props }),
    createComponent(DatePicker, { label: "Bis", dateConfig, get min() { return from.value(); }, ...until.props }),
    createComponent(DateRangePicker, { label: "Aufenthalt", dateConfig, get min() { return from.value(); }, ...stay.props }),
    createComponent(TimeInput, { label: "Öffnet", ...opens.props }),
    createComponent(TimeInput, { label: "Schließt", get min() { return opens.value(); }, ...closes.props }),
    createComponent(DatePicker, { label: "Alter Tag", dateConfig, value: () => plain().date }),
    createComponent(Button, { children: "Notiz", onClick: () => setPlain({ ...plain(), note: plain().note + 1 }) }),
    createComponent(Button, {
      children: "Dialog",
      onClick: async () => log("dialog " + JSON.stringify(await prompts.form({
        title: "Frist", fields: { due: { type: "datetime", dateOnly: true, label: "Fällig", default: "2026-11-11" } },
      }))),
    }),
  ],
  document.getElementById("app"),
);

// A button that asks its fields with createTypedFields, and a form that the browser sends.
const area = createTypedFields();
window.pending = [];
const expiry = typed("expiry", null);
const report = typed("report", { start: null, end: null });
const alarm = typed("alarm", null);
const value = ({ value, onValueChange }) => ({ value, onValueChange });
render(
  () => [
    createEffect(on(createMemo(() => area.pending()), (pending) => window.pending.push(pending))),
    createComponent(Button, {
      children: "Sichern",
      onClick: () => log(area.check() ? "saved " + JSON.stringify([expiry.value(), report.value(), alarm.value()]) : "nothing saved"),
    }),
    createComponent(area.Fields, {
      get children() {
        return [
          createComponent(DatePicker, { label: "Ablauf", dateConfig, get min() { return from.value(); }, ...value(expiry.props) }),
          createComponent(DateRangePicker, { label: "Bericht", dateConfig, ...value(report.props) }),
          createComponent(TimeInput, { label: "Weckzeit", ...value(alarm.props) }),
        ];
      },
    }),
  ],
  document.getElementById("area"),
);
const form = document.getElementById("form");
form.addEventListener("submit", (event) => { event.preventDefault(); log("submitted"); });
render(
  () => [
    createComponent(Button, { children: "Absenden", type: "submit" }),
    createComponent(DatePicker, { label: "Stichtag", dateConfig, value: null }),
    createComponent(DateRangePicker, { label: "Auswertung", dateConfig, value: { start: null, end: null } }),
    // their limits are the values of other fields
    createComponent(DatePicker, { label: "Frist", dateConfig, get min() { return from.value(); }, value: null }),
    createComponent(DateRangePicker, { label: "Laufzeit", dateConfig, get min() { return from.value(); }, value: { start: null, end: null } }),
    createComponent(TimeInput, { label: "Anpfiff", get min() { return opens.value(); }, value: null }),
  ],
  form,
);
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the typed validity fixture for the browser.");
const script = await build.outputs[0]!.text();

declare global {
  interface Window {
    heard?: string[];
    /** The answers of `pending()` that differ from the one before, in order. */
    pending?: boolean[];
  }
}

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const viewports = {
  click: { viewport: { width: 1440, height: 1200 } },
  tap: { viewport: { width: 390, height: 1200 }, hasTouch: true },
} as const;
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
const withPage = async (how: keyof typeof viewports, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ ...viewports[how], timezoneId: "UTC", locale: "de-DE" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.addInitScript(pinPageClock, Date.parse("2026-11-02T10:00:00.000Z"));
    // A real http document: the phone sheets use history entries, which WebKit does not keep for about:blank.
    await page.route("https://validity.test/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body:
          `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>` +
          `<style>*, *::before, *::after { transition: none !important; animation: none !important }</style></head>` +
          `<body class="k2b-ui"><main id="app" style="display:flex;flex-direction:column;align-items:flex-start;gap:12px;padding:24px;max-width:420px"></main><section id="area" style="padding:24px;max-width:420px"></section><form id="form" style="padding:24px;max-width:420px"></form></body></html>`,
      }),
    );
    await page.goto("https://validity.test/");
    await page.addScriptTag({ content: script });
    await field(page, "Tag").waitFor();
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const field = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
const time = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const press = (page: Page, name: string, how: keyof typeof viewports = "click") => page.getByRole("button", { name, exact: true })[how]();
const heard = (page: Page) => page.evaluate(() => window.heard!.splice(0));

for (const how of ["click", "tap"] as const)
  test(`a day that does not exist, then a ${how} on the button at once: the page sends nothing until it is right`, async () => {
    await withPage(how, async (page) => {
      await field(page, "Tag").fill("31.11.2026");
      expect(await heard(page)).toEqual([]);
      await press(page, "Senden", how);
      expect(await heard(page)).toEqual(["day right false"]);
      expect(await field(page, "Tag").inputValue()).toBe("31.11.2026");
      await press(page, "Senden", how);
      expect(await heard(page)).toEqual([]);
      // the text means an allowed day again as it is typed; leaving the field applies it
      await field(page, "Tag").fill("30.11.2026");
      expect(await heard(page)).toEqual(["day right true"]);
      await press(page, "Senden", how);
      expect(await heard(page)).toEqual(['day "2026-11-30"', "sent"]);
    });
  }, 30_000);

test("limits and a required field: what the field refuses is not right; a day from the calendar is", async () => {
  await withPage("click", async (page) => {
    await field(page, "Tag").fill("1.12.2026");
    await press(page, "Senden");
    expect(await heard(page)).toEqual(["day right false"]);
    await field(page, "Tag").fill("");
    expect(await heard(page)).toEqual(["day right true"]);
    // required: the field keeps its day and says so
    await press(page, "Senden");
    expect(await heard(page)).toEqual(["day right false"]);
    await field(page, "Tag").click();
    await page.locator('.k2b-date-popover:popover-open [data-date-day="2026-11-12"]').click();
    expect(await heard(page)).toEqual(["day right true", 'day "2026-11-12"']);

    await time(page, "Beginn").fill("23:00");
    await press(page, "Senden");
    expect(await heard(page)).toEqual(["start right false"]);
    await time(page, "Beginn").press("Escape");
    expect(await heard(page)).toEqual(["start right true"]);
    await press(page, "Senden");
    expect(await heard(page)).toEqual(["sent"]);
  });
}, 30_000);

test("a range is right when both days are, in their order", async () => {
  await withPage("click", async (page) => {
    const end = page.getByRole("combobox", { name: /^Zeitraum.*Ende|Ende.*Zeitraum/ });
    await end.fill("31.11.2026");
    await press(page, "Senden");
    expect(await heard(page)).toEqual(["span right false"]);
    await end.fill("1.11.2026");
    await press(page, "Senden");
    // a day, but before the start: right while it is typed, refused when the field is left
    expect(await heard(page)).toEqual(["span right true", "span right false"]);
    await end.fill("4.11.2026");
    await press(page, "Senden");
    expect(await heard(page)).toEqual(["span right true", 'span {"start":"2026-11-02","end":"2026-11-04"}', "sent"]);
  });
}, 30_000);

test("a limit that moves takes text it now allows; text that is still refused stays refused", async () => {
  await withPage("click", async (page) => {
    const last = field(page, "Bis");
    const span = page.getByRole("combobox", { name: /Aufenthalt/ });
    await last.fill("3.11.2026");
    await last.press("Enter");
    await span.first().fill("4.11.2026");
    await span.first().press("Enter");
    expect(await heard(page)).toEqual(["until right false", "stay right false"]);
    // the 5th still leaves both out, the 1st no longer does
    await field(page, "Von").fill("5.11.2026");
    await field(page, "Von").press("Enter");
    expect(await heard(page)).toEqual(['from "2026-11-05"']);
    expect(await last.inputValue()).toBe("3.11.2026");
    await field(page, "Von").fill("1.11.2026");
    await field(page, "Von").press("Enter");
    const now = await heard(page);
    expect(now[0]).toBe('from "2026-11-01"');
    expect(now.slice(1).sort()).toEqual([
      "stay right true",
      'stay {"start":"2026-11-04","end":"2026-11-12"}',
      'until "2026-11-03"',
      "until right true",
    ]);
    expect(await last.getAttribute("aria-invalid")).toBeNull();
    expect(await last.inputValue()).toBe("03.11.2026");

    await time(page, "Schließt").fill("09:00");
    await time(page, "Schließt").press("Enter");
    await time(page, "Öffnet").fill("08:00");
    await time(page, "Öffnet").press("Enter");
    const times = await heard(page);
    expect(times.slice(0, 2)).toEqual(["closes right false", 'opens "08:00"']);
    expect(times.slice(2).sort()).toEqual(['closes "09:00"', "closes right true"]);
  });
}, 30_000);

test("another value replaces refused text; a disabled field and one that goes away refuse nothing", async () => {
  await withPage("click", async (page) => {
    await field(page, "Tag").fill("nie");
    await time(page, "Beginn").fill("99");
    await press(page, "Vorgaben");
    expect(await heard(page)).toEqual(["day right false", "start right false", "day right true", "start right true"]);
    expect(await field(page, "Tag").inputValue()).toBe("20.11.2026");
    expect(await time(page, "Beginn").inputValue()).toBe("08:00");

    await time(page, "Beginn").fill("99");
    await press(page, "Sperren");
    expect(await heard(page)).toEqual(["start right false", "start right true"]);
    await press(page, "Sperren");
    expect(await heard(page)).toEqual(["start right false"]);
    await press(page, "Ausblenden");
    expect(await heard(page)).toEqual(["start right true"]);
  });
}, 30_000);

test("a page that answers with the same value keeps the refused text; one that does not listen is as before", async () => {
  await withPage("click", async (page) => {
    const fields = [
      [field(page, "Gemeinsamer Tag"), "31.11.2026"],
      [page.getByRole("combobox", { name: /Gemeinsame Tage/ }).first(), "31.11.2026"],
      [time(page, "Gemeinsame Zeit"), "99"],
    ] as const;
    for (const [input, text] of fields) {
      await input.fill(text);
      await input.press("Enter");
      expect(await heard(page)).toEqual(["together right false"]);
      expect(await input.inputValue()).toBe(text);
      await input.press("Escape");
      expect(await heard(page)).toEqual(["together right true"]);
    }
    await field(page, "Alter Tag").fill("31.11.2026");
    await field(page, "Alter Tag").press("Enter");
    expect(await field(page, "Alter Tag").inputValue()).toBe("31.11.2026");
    await press(page, "Notiz");
    expect(await field(page, "Alter Tag").inputValue()).toBe("11.11.2026");
  });
}, 30_000);

test("the dialog of a prompt stays open while its date field refuses the text", async () => {
  await withPage("click", async (page) => {
    await press(page, "Dialog");
    const due = page.getByRole("dialog").getByRole("combobox", { name: "Fällig", exact: true });
    await due.fill("31.11.2026");
    const save = page.locator("dialog[open] button[type='submit']");
    await save.click();
    expect(await due.getAttribute("aria-invalid")).toBe("true");
    expect(await due.inputValue()).toBe("31.11.2026");
    expect(await heard(page)).toEqual([]);
    await due.fill("30.11.2026");
    await save.click();
    await page.waitForFunction(() => window.heard!.length > 0);
    expect(await heard(page)).toEqual(['dialog {"due":"2026-11-30"}']);
  });
}, 30_000);

for (const how of ["click", "tap"] as const)
  test(`createTypedFields: a ${how} on the button saves nothing while a field refuses its text, and that field has the focus`, async () => {
    await withPage(how, async (page) => {
      const invalid = () => page.evaluate(() => (document.activeElement as HTMLInputElement).value);
      const end = page.getByRole("combobox", { name: /^Bericht.*Ende|Ende.*Bericht/ });
      const start = page.getByRole("combobox", { name: /^Bericht/ }).first();
      await time(page, "Weckzeit").fill("99");
      await field(page, "Ablauf").fill("31.11.2026");
      await press(page, "Sichern", how);
      expect(await heard(page)).toEqual(["nothing saved"]);
      expect(await invalid()).toBe("31.11.2026");
      expect(await field(page, "Ablauf").getAttribute("aria-invalid")).toBe("true");

      // refused for a limit: once that moved, the field takes the day by itself
      await field(page, "Ablauf").fill("5.11.2026");
      await field(page, "Von").fill("1.11.2026");
      await field(page, "Von").press("Enter");
      expect(await heard(page)).toEqual(['from "2026-11-01"', 'expiry "2026-11-05"']);
      await start.fill("2.11.2026");
      await end.fill("31.11.2026");
      await press(page, "Sichern", how);
      expect(await heard(page)).toEqual(["nothing saved"]);
      expect(await invalid()).toBe("31.11.2026");
      await end.fill("30.11.2026");
      await press(page, "Sichern", how);
      expect(await heard(page)).toEqual(['report {"start":"2026-11-02","end":"2026-11-30"}', "nothing saved"]);
      expect(await invalid()).toBe("99");
      await time(page, "Weckzeit").fill("");
      await press(page, "Sichern", how);
      expect(await heard(page)).toEqual(['saved ["2026-11-05",{"start":"2026-11-02","end":"2026-11-30"},null]']);
    });
  }, 30_000);

test("createTypedFields: pending from the first key until the page has the text, without a gap; refused text keeps counting", async () => {
  await withPage("click", async (page) => {
    const pending = () => page.evaluate(() => window.pending!.splice(0));
    const end = page.getByRole("combobox", { name: /^Bericht.*Ende|Ende.*Bericht/ });
    const start = page.getByRole("combobox", { name: /^Bericht/ }).first();
    expect(await pending()).toEqual([false]);
    for (const { input, wrong, right, sent } of [
      { input: field(page, "Ablauf"), wrong: "31.11.2026", right: "30.11.2026", sent: 'expiry "2026-11-30"' },
      { input: time(page, "Weckzeit"), wrong: "99", right: "7", sent: 'alarm "07:00"' },
    ]) {
      await input.fill(wrong);
      await input.press("Enter");
      await input.fill(right);
      expect(await pending()).toEqual([true]);
      await input.press("Enter");
      expect(await pending()).toEqual([false]);
      expect(await heard(page)).toEqual([sent]);
    }
    // a range without its end is none
    await start.fill("2.11.2026");
    await start.press("Enter");
    expect(await pending()).toEqual([true]);
    await end.fill("4.11.2026");
    await end.press("Enter");
    expect(await pending()).toEqual([false]);
    expect(await heard(page)).toEqual(['report {"start":"2026-11-02","end":"2026-11-04"}']);
  });
}, 30_000);

test("a form that the browser sends stops at a refused day and at a refused end of a range", async () => {
  await withPage("click", async (page) => {
    const end = page.getByRole("combobox", { name: /^Auswertung.*Ende|Ende.*Auswertung/ });
    const start = page.getByRole("combobox", { name: /^Auswertung/ }).first();
    await field(page, "Stichtag").fill("31.11.2026");
    await press(page, "Absenden");
    expect(await field(page, "Stichtag").evaluate((input) => input === document.activeElement)).toBe(true);
    await field(page, "Stichtag").fill("30.11.2026");
    await start.fill("2.11.2026");
    await end.fill("1.11.2026");
    await press(page, "Absenden");
    expect(await end.evaluate((input) => input === document.activeElement)).toBe(true);
    expect(await heard(page)).toEqual([]);
    await end.fill("3.11.2026");
    await press(page, "Absenden");
    expect(await heard(page)).toEqual(["submitted"]);
  });
}, 30_000);

test("a form that stopped at a limit is sent once the limit moved and allows the text", async () => {
  await withPage("click", async (page) => {
    const end = page.getByRole("combobox", { name: /^Laufzeit.*Ende|Ende.*Laufzeit/ });
    const start = page.getByRole("combobox", { name: /^Laufzeit/ }).first();
    await field(page, "Frist").fill("5.11.2026");
    await start.fill("5.11.2026");
    await end.fill("6.11.2026");
    await time(page, "Anpfiff").fill("09:00");
    await press(page, "Absenden");
    expect(await heard(page)).toEqual([]);
    await field(page, "Von").fill("1.11.2026");
    await field(page, "Von").press("Enter");
    await time(page, "Öffnet").fill("08:00");
    await time(page, "Öffnet").press("Enter");
    await press(page, "Absenden");
    expect(await heard(page)).toEqual(['from "2026-11-01"', 'opens "08:00"', "submitted"]);
  });
}, 30_000);
