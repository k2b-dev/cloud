import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Setup } from "../../test/v2-unsaved-dialog.client";
import { measureV2Layout } from "./testing";

// The line that saves the changes of a dialog (#7374) on test/v2-unsaved-dialog.client.tsx: 44 px high with a mouse,
// 52 px on a phone and a touch screen, with any number of changes and with none. The first change, the last one that
// goes and a failed save move neither what a person reads nor a button under their pointer.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** `CLOUD_UNSAVED_DIALOG_SHOTS=<dir>` also saves light pictures of each state. */
const shots = process.env.CLOUD_UNSAVED_DIALOG_SHOTS;
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-unsaved-dialog.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Screen = { width: number; height?: number; touch?: boolean };
const mouse: Screen = { width: 1440, height: 900 };
const tablet: Screen = { width: 1180, height: 820, touch: true };
const small: Screen = { width: 820, height: 1180, touch: true };
const phone: Screen = { width: 390, height: 844, touch: true };
const named = (screen: Screen) => `${screen.width} px${screen.touch ? " with touch" : ""}`;
/** The height the issue names. */
const high = (screen: Screen) => (screen.touch ? 52 : 44);

/** `sheet` replaces the stylesheet, such as one with a safe area. */
const open = async (screen: Screen, setup: Setup, run: (page: Page) => Promise<void>, moreCss = "", sheet = css) => {
  const context = await browser.newContext({
    viewport: { width: screen.width, height: screen.height ?? 844 },
    isMobile: screen.touch === true,
    hasTouch: screen.touch === true,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    // with the fonts of Cloud, whose width decides what stands beside what
    await page.route("http://unsaved-dialog.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path !== "/"
        ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
        : route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="${setup.locale ?? "de"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${sheet}</style><style>${testCss}${moreCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
          });
    });
    await page.goto("http://unsaved-dialog.test/");
    await page.evaluate((value) => {
      window.__k2Setup = value;
    }, setup);
    await page.addScriptTag({ content: client });
    // a script that fails says why
    expect(errors).toEqual([]);
    await page.waitForFunction(() => window.__k2Mounted === true);
    if (!setup.page) await page.getByRole("dialog").waitFor({ state: "visible" });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const count = async (page: Page, value: number) => {
  await page.evaluate((next) => window.__k2Line!.count(next), value);
  await settled(page);
};
const refuse = (page: Page, reason: string | null) => page.evaluate((next) => window.__k2Line!.refuse(next), reason);
const hits = (page: Page) => page.evaluate(() => window.__k2Hits!.splice(0));
const shoot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${browserName}-${name}.png` });
};

/** What a person sees of the dialog, in pixels of the window: a part that is not there is `undefined`. */
const look = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element | null | undefined) => {
      if (!element) return undefined;
      const { left, top, right, bottom } = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 10) / 10;
      return { left: round(left), top: round(top), right: round(right), bottom: round(bottom) };
    };
    const dialog = document.querySelector(".k2-dialog")!;
    const foot = dialog.querySelector(':scope > [data-slot="foot"] > .k2-bar')!;
    const buttons = [...foot.querySelectorAll<HTMLElement>(".k2-btn, .k2-unsaved-show")];
    return {
      dialog: box(dialog),
      title: box(dialog.querySelector(".k2-dialog-title")),
      rows: [...dialog.querySelectorAll(".k2-dialog-body .k2-row")].map((row) => box(row)!.top),
      field: box(dialog.querySelector("input")),
      line: Math.round(foot.getBoundingClientRect().height * 10) / 10,
      foot: box(foot)!,
      // the words or the way to another task at the foot's start
      start: box(foot.querySelector(":scope > .k2-dialog-status:not([data-empty]), :scope > .k2-dialog-aside")),
      // from the right: the main action, "Discard", the number as a button
      buttons: buttons.map((button) => box(button)!).reverse(),
      // words that are cut, or a button that stands out of the line
      cut: [...foot.querySelectorAll<HTMLElement>(".k2-btn, .k2-unsaved-text, .k2-bars-count, .k2-unsaved-idle, .k2-unsaved")]
        .filter((part) => {
          const inside = part.getBoundingClientRect();
          // words that only a screen reader hears
          if (inside.width <= 1) return false;
          const room = foot.getBoundingClientRect();
          return (
            part.scrollWidth > part.clientWidth + 1 ||
            inside.left < room.left ||
            inside.right > room.right ||
            inside.top < room.top ||
            inside.bottom > room.bottom
          );
        })
        .map((part) => part.className),
    };
  });
type Look = Awaited<ReturnType<typeof look>>;
/** What may not move: the dialog, its title and its content. */
const still = ({ dialog, title, rows, field }: Look) => ({ dialog, title, rows, field });
const centre = (box: { left: number; top: number; right: number; bottom: number }) =>
  [(box.left + box.right) / 2, (box.top + box.bottom) / 2] as const;

const short = "Keine Verbindung.";
const long =
  "Der Server nimmt gerade keine Änderungen an, weil die Verbindung zur Datenbank seit einigen Minuten unterbrochen ist. Deine Änderungen sind noch da. Versuche es in ein paar Minuten noch einmal oder sag der Verwaltung Bescheid, wenn es morgen noch so ist. Bis dahin behalten alle den Zugriff, den sie jetzt haben, auch wer gerade entfernt werden sollte.";

for (const screen of [mouse, tablet, small, phone])
  test(`${named(screen)}: the line is ${high(screen)} px high with 0, 1, 12 and 1,000 changes and while it saves, and nothing moves`, async () => {
    for (const locale of ["de", "en"] as const)
      await open(screen, { locale, show: locale === "en" }, async (page) => {
        const first = await look(page);
        expect(first.line).toBe(high(screen));
        expect(first.cut).toEqual([]);
        await shoot(page, `${screen.width}-${locale}-0`);
        let acts: unknown;
        for (const changes of [1, 12, 123, 1000]) {
          await count(page, changes);
          const now = await look(page);
          expect(now.line).toBe(high(screen));
          expect(still(now)).toEqual(still(first));
          expect(now.cut).toEqual([]);
          // neither button moves with the number
          acts ??= now.buttons.slice(0, 2);
          expect(now.buttons.slice(0, 2)).toEqual(acts as typeof now.buttons);
          await shoot(page, `${screen.width}-${locale}-${changes}`);
        }
        expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
        // while it saves, also in the time in which the save has taken the changes away
        await page.evaluate(() => window.__k2Line!.takes(250));
        const words = () => page.locator(".k2-unsaved").innerText();
        const said = await words();
        await page.locator(".k2-unsaved .k2-btn").last().click();
        await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") !== null);
        expect(await look(page)).toEqual({ ...(await look(page)), ...still(first), line: high(screen) });
        expect(await words()).toBe(said);
        await shoot(page, `${screen.width}-${locale}-saving`);
        await page.locator(".k2-unsaved").waitFor({ state: "detached" });
        await settled(page);
        expect(await look(page)).toEqual(first);
        expect(await hits(page)).toEqual(["save"]);
      });
  }, 60_000);

for (const screen of [tablet, small, phone])
  test(`${named(screen)}: every button of the line reacts on 44 px, and no two areas meet`, async () => {
    for (const [changes, more] of [
      [0, undefined],
      [12, undefined],
      [12, ["Exportieren"]],
    ] as const)
      await open(screen, { show: true, more }, async (page) => {
        await count(page, changes);
        const areas = await page.evaluate(() => {
          const buttons = [...document.querySelectorAll<HTMLElement>('.k2-dialog > [data-slot="foot"] :is(.k2-btn, .k2-unsaved-show)')];
          return buttons.map((button) => {
            const box = button.getBoundingClientRect();
            const hit = (x: number, y: number) => button.contains(document.elementFromPoint(x, y));
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            let up = 0;
            let down = 0;
            while (hit(x, y - up - 0.5)) up += 0.5;
            while (hit(x, y + down + 0.5)) down += 0.5;
            return { high: up + down, wide: box.width, drawn: box.height, edges: [hit(box.left + 1, y), hit(box.right - 1, y)] };
          });
        });
        expect(areas).toHaveLength((changes === 0 ? 1 : 3) + (more ? 1 : 0));
        for (const area of areas) {
          expect(area.high).toBeGreaterThanOrEqual(43.5);
          expect(area.wide).toBeGreaterThanOrEqual(44);
          expect(area.drawn).toBe(36);
          expect(area.edges).toEqual([true, true]);
        }
      });
  }, 30_000);

/** A text size of 200 %, as a browser's own setting for text applies it. */
const large =
  ".k2-dialog { --k2-t-row: 400 26px/40px var(--k2-font) !important; --k2-t-meta: 400 24px/32px var(--k2-font) !important; --k2-unsaved-font: 400 26px/40px var(--k2-font) !important; }";

test("the numbers, the words and both buttons fit the smallest dialog, in German and English, and enlarged text is not cut", async () => {
  for (const locale of ["de", "en"] as const)
    for (const show of [false, true])
      await open({ width: 320, height: 640, touch: true }, { locale, show }, async (page) => {
        const first = await look(page);
        for (const changes of [1, 12, 123, 1000]) {
          await count(page, changes);
          const now = await look(page);
          expect(now.cut).toEqual([]);
          expect(now.line).toBe(52);
          expect(still(now)).toEqual(still(first));
        }
        await shoot(page, `320-${locale}${show ? "-show" : ""}-1000`);
      });
  for (const [screen, wide] of [
    [mouse, false],
    [mouse, true],
    [phone, false],
  ] as const)
    await open(
      screen,
      { rows: 30, wide },
      async (page) => {
        const first = await look(page);
        expect(first.cut).toEqual([]);
        await count(page, 12);
        const now = await look(page);
        expect(now.cut).toEqual([]);
        // the line may need a second one; the content gives the room and stays
        expect(still(now)).toEqual(still(first));
        // in a wide dialog it needs none
        if (wide) expect(now.line).toBe(first.line);
        await shoot(page, `${screen.width}${wide ? "-wide" : ""}-large-12`);
        await count(page, 0);
        expect(await look(page)).toEqual(first);
      },
      large,
    );
}, 60_000);

// #6199 in a dialog: the reason of a failure is longer than the words it replaces, and "Erneut versuchen" than
// "Speichern". The line has the dialog's width, so it is the line that grows, upwards and over the content.
for (const screen of [mouse, tablet, small, phone])
  for (const rows of [4, 40])
    test(`${named(screen)}, ${rows} rows: a failed save moves nothing a person reads, and a second press at the same place saves again`, async () => {
      await open(screen, { rows }, async (page) => {
        await count(page, 12);
        // read to its end, where the line grows over it
        await page.locator(".k2-dialog-body").evaluate((body) => body.scrollTo({ top: body.scrollHeight }));
        await settled(page);
        const before = await look(page);
        for (const [name, reason] of [
          ["short", short],
          ["long", long],
        ] as const) {
          await refuse(page, reason);
          const place = centre(before.buttons[0]!);
          await page.mouse.click(...place);
          await page.getByText(`Nicht gespeichert: ${reason}`).waitFor();
          await settled(page);
          const failed = await look(page);
          await shoot(page, `${screen.width}-${rows}-failed-${name}`);
          expect(still(failed)).toEqual(still(before));
          expect(failed.cut).toEqual([]);
          // the line's end stays, it grows upwards
          expect(failed.foot.bottom).toBe(before.foot.bottom);
          expect(failed.line).toBeGreaterThanOrEqual(high(screen));
          // whole lines above the buttons, or no higher than the line
          if (name === "short" && screen.width !== 390) expect(failed.line).toBe(high(screen));
          if (name === "long") expect(failed.line).toBeGreaterThan(high(screen) + 30);
          // a second and a third press at the same place, and at every corner of the button that was pressed
          const { left, top, right, bottom } = before.buttons[0]!;
          for (const [x, y] of [place, [left + 2, top + 2], [right - 2, bottom - 2], [left + 2, bottom - 2]] as const) {
            await page.mouse.click(x, y);
            await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") === null);
          }
          await settled(page);
          expect(await look(page)).toEqual(failed);
          expect(await hits(page)).toEqual(["save", "save", "save", "save", "save"]);
          // (in a list that scrolls a row's line may stand near the title's)
          if (rows === 4) expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
        }
        // the next success gives the room back
        await refuse(page, null);
        await page.getByRole("button", { name: "Erneut versuchen" }).click();
        await page.locator(".k2-unsaved").waitFor({ state: "detached" });
        await settled(page);
        const after = await look(page);
        expect(after.line).toBe(high(screen));
        expect(still(after)).toEqual(still(before));
      });
    }, 30_000);

test("two quick presses on Speichern with a server that refuses hit nothing else", async () => {
  for (const screen of [mouse, phone])
    await open(screen, {}, async (page) => {
      await count(page, 1);
      await refuse(page, long);
      await page.evaluate(() => window.__k2Line!.takes(0));
      await page.mouse.dblclick(...centre((await look(page)).buttons[0]!));
      await page.getByRole("alert").filter({ hasText: "Nicht gespeichert" }).waitFor();
      await settled(page);
      expect(new Set(await hits(page))).toEqual(new Set(["save"]));
    });
}, 30_000);

test("a dialog of two rows is not covered: it grows upwards, and its buttons stay", async () => {
  for (const screen of [mouse, phone])
    await open(screen, { rows: 0 }, async (page) => {
      await count(page, 1);
      const before = await look(page);
      await refuse(page, long);
      await page.mouse.click(...centre(before.buttons[0]!));
      await page.getByText(`Nicht gespeichert: ${long}`).waitFor();
      await settled(page);
      const failed = await look(page);
      await shoot(page, `${screen.width}-tiny-failed`);
      // (a dialog of an odd height stands in the middle on half a pixel)
      expect(Math.abs(failed.dialog!.bottom - before.dialog!.bottom)).toBeLessThanOrEqual(0.5);
      expect(failed.dialog!.top).toBeLessThan(before.dialog!.top);
      expect(failed.field!.bottom).toBeLessThanOrEqual(failed.foot.top);
      expect(Math.abs(failed.buttons[0]!.bottom - before.buttons[0]!.bottom)).toBeLessThanOrEqual(0.5);
    });
}, 30_000);

/** The field "Notiz" stands whole between the title and the line, in a dialog that stands within the window. */
const inSight = async (page: Page) => {
  const now = await look(page);
  const { top, bottom, tall } = await page.locator(".k2-dialog-body").evaluate((body) => {
    const box = body.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, tall: window.innerHeight };
  });
  expect(now.field!.top).toBeGreaterThanOrEqual(top - 0.5);
  expect(now.field!.bottom).toBeLessThanOrEqual(Math.min(bottom, now.foot.top) + 0.5);
  expect(now.dialog!.top).toBeGreaterThanOrEqual(0);
  expect(now.foot.bottom).toBeLessThanOrEqual(tall);
  expect(now.cut).toEqual([]);
  return now;
};

// The application saves by itself and reports the failure while the person writes: the line must not cover their field.
for (const screen of [mouse, tablet, small, phone, { width: 390, height: 430, touch: true }])
  test(`${named(screen)}, ${screen.height} px high: a failure that is reported while a person writes leaves their field in sight`, async () => {
    for (const rows of [0, 4, 12])
      await open(screen, { rows }, async (page) => {
        const note = page.getByRole("textbox", { name: "Notiz" });
        await note.click();
        await page.keyboard.type("bis Freitag");
        await settled(page);
        const before = await inSight(page);
        for (const [name, reason] of [
          ["short", short],
          ["long", long],
        ] as const) {
          await page.evaluate((value) => window.__k2Line!.report(value), reason);
          await settled(page);
          const failed = await inSight(page);
          await shoot(page, `${screen.width}x${screen.height}-${rows}-reported-${name}`);
          // a dialog with air under it grows into that air: nothing moves under the person's eyes
          if (screen.width >= 1024 && rows < 12) expect(still(failed)).toEqual({ ...still(before), dialog: failed.dialog });
          // a sheet stands on the window's bottom
          if (screen.width < 1024) expect(failed.dialog!.bottom).toBe(before.dialog!.bottom);
          expect(await note.evaluate((field) => field === document.activeElement)).toBe(true);
          // writing goes on and moves nothing
          await page.keyboard.type("s");
          await settled(page);
          const on = await look(page);
          expect({ ...on, field: undefined }).toEqual({ ...failed, field: undefined });
          // (the browser itself may scroll a sheet's content by a pixel to the caret)
          expect(Math.abs(on.field!.top - failed.field!.top)).toBeLessThanOrEqual(screen.width < 1024 ? 1 : 0);
        }
        // the next try fails with a shorter reason: the button stays under the pointer that pressed it
        const long_ = await look(page);
        await refuse(page, short);
        const place = centre(long_.buttons[0]!);
        for (let press = 0; press < 2; press++) {
          await page.mouse.click(...place);
          await page.evaluate((value) => window.__k2Line!.report(value), short);
          await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") === null);
          await settled(page);
          const again = await look(page);
          expect(again.dialog).toEqual(long_.dialog);
          expect(again.buttons[0]).toEqual(long_.buttons[0]!);
        }
        expect(await hits(page)).toEqual(["save", "save"]);
        await page.evaluate(() => window.__k2Line!.report(undefined));
        await refuse(page, null);
        // a sheet that gets lower stands on the window's bottom again with the next frame
        await settled(page);
        await page.mouse.click(...centre((await look(page)).buttons[0]!));
        await page.locator(".k2-unsaved").waitFor({ state: "detached" });
        await settled(page);
        const after = await look(page);
        expect(after.line).toBe(high(screen));
        expect(after.dialog).toEqual(before.dialog);
      });
  }, 60_000);

// Without `idle` the application shows its own, ordinary buttons while nothing is open: a foot of another height.
for (const screen of [mouse, tablet, small, phone])
  test(`${named(screen)}: where ordinary buttons gave way to the line, a failed save moves nothing either`, async () => {
    await open(screen, { own: true }, async (page) => {
      const ordinary = await look(page);
      expect(ordinary.line).toBeGreaterThan(high(screen));
      // twice: the second time the line comes back after a save took it away
      for (const reason of [short, long]) {
        await page.getByRole("textbox", { name: "Notiz" }).click();
        await page.keyboard.type("x");
        await settled(page);
        const before = await look(page);
        expect(before.line).toBe(high(screen));
        await refuse(page, reason);
        const { left, top, right, bottom } = before.buttons[0]!;
        await page.mouse.click(...centre(before.buttons[0]!));
        await page.getByText(`Nicht gespeichert: ${reason}`).waitFor();
        await settled(page);
        const failed = await look(page);
        await shoot(page, `${screen.width}-own-failed-${reason === short ? "short" : "long"}`);
        expect(still(failed)).toEqual(still(before));
        expect(failed.foot.bottom).toBe(before.foot.bottom);
        // no empty strip between the content and the line
        const end = await page.locator(".k2-dialog-body").evaluate((body) => body.getBoundingClientRect().bottom);
        expect(Math.abs(end - failed.foot.top)).toBeLessThanOrEqual(1.5);
        for (const [x, y] of [
          [left + 2, top + 2],
          [right - 2, bottom - 2],
        ] as const) {
          await page.mouse.click(x, y);
          await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") === null);
        }
        await settled(page);
        expect(await look(page)).toEqual(failed);
        expect(await hits(page)).toEqual(["save", "save", "save"]);
        await refuse(page, null);
        await page.getByRole("button", { name: "Erneut versuchen" }).click();
        await page.locator(".k2-unsaved").waitFor({ state: "detached" });
        await settled(page);
        const after = await look(page);
        expect(after.line).toBe(ordinary.line);
        expect(await hits(page)).toEqual(["save"]);
      }
    });
  }, 30_000);

const answer = "Der Server antwortet gerade nicht, versuche es gleich noch einmal.";

// An application may have a button of its own beside the line, such as an export.
for (const screen of [mouse, tablet, phone, { width: 320, height: 700, touch: true }])
  test(`${named(screen)}: with another button in the foot the line stays inside the dialog, also after a failed save`, async () => {
    for (const show of [false, true])
      for (const reason of [answer, long])
        await open(screen, { rows: 6, more: ["Exportieren"], show }, async (page) => {
          const first = await look(page);
          if (screen.width > 320) expect(first.line).toBe(high(screen));
          for (const changes of [1, 1000, 12]) {
            await count(page, changes);
            const now = await look(page);
            expect(now.line).toBe(first.line);
            expect(still(now)).toEqual(still(first));
            expect(now.cut).toEqual([]);
            expect(now.buttons.at(-1)).toEqual(first.buttons.at(-1)!);
          }
          const before = await look(page);
          await refuse(page, reason);
          await page.mouse.click(...centre(before.buttons[0]!));
          await page.getByText(`Nicht gespeichert: ${reason}`).waitFor();
          await settled(page);
          const failed = await look(page);
          await shoot(page, `${screen.width}${show ? "-show" : ""}-more-failed-${reason === long ? "long" : "two"}`);
          expect(still(failed)).toEqual(still(before));
          expect(failed.cut).toEqual([]);
          // (on a row of its own the other button rises with the line)
          if (screen.width > 320) expect(failed.buttons.at(-1)).toEqual(before.buttons.at(-1)!);
          expect(failed.buttons[0]!.right).toBe(before.buttons[0]!.right);
          expect(failed.buttons[0]!.bottom).toBe(before.buttons[0]!.bottom);
          const { left, top, right, bottom } = before.buttons[0]!;
          for (const [x, y] of [
            [left + 2, top + 2],
            [right - 2, bottom - 2],
          ] as const) {
            await page.mouse.click(x, y);
            await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") === null);
          }
          await settled(page);
          expect(await look(page)).toEqual(failed);
          expect(await hits(page)).toEqual(["save", "save", "save"]);
          await page.getByRole("button", { name: "Verwerfen" }).click();
          await settled(page);
          expect(await look(page)).toEqual(first);
          // the line that comes with a reason, such as one the application reports with its first change
          await page.evaluate((value) => {
            window.__k2Line!.report(value);
            window.__k2Line!.count(12);
          }, reason);
          await settled(page);
          // a centred dialog gave its field the focus: it stays in sight, and the dialog grows down for that; a phone's
          // keyboard waits for a press, so there the line grows over the content
          const came = await (screen.width >= 1024 ? inSight : look)(page);
          expect(came.cut).toEqual([]);
          expect(still(came)).toEqual({ ...still(before), dialog: screen.width >= 1024 ? came.dialog : before.dialog });
          expect(came.buttons[0]!.right).toBe(before.buttons[0]!.right);
        });
  }, 60_000);

// What changes the dialog while the reason of a failed save stands there must not become part of its size at rest.
for (const screen of [mouse, tablet, phone])
  for (const change of ["rows", "window"] as const)
    test(`${named(screen)}: after ${change === "rows" ? "rows that come by themselves" : "a window of another height"} under a failed save, the next failed save moves nothing`, async () => {
      for (const reason of [short, answer, long])
        for (const way of ["saved", "discarded"] as const)
          await open(screen, { rows: 3 }, async (page) => {
            const save = async () => {
              const { buttons } = await look(page);
              await page.mouse.click(...centre(buttons[0]!));
              await page.getByText(`Nicht gespeichert: ${reason}`).waitFor();
              await settled(page);
            };
            await count(page, 2);
            const start = await look(page);
            await refuse(page, reason);
            await save();
            if (change === "rows") await page.evaluate(() => window.__k2Line!.rows(5));
            else await page.setViewportSize({ width: screen.width, height: screen.height! - 120 });
            await settled(page);
            const changed = await look(page);
            // on a screen with air the rows that were there stay, and the dialog grows down
            if (change === "rows" && screen.width >= 1024) expect(changed.rows.slice(0, 3)).toEqual(start.rows);
            await refuse(page, null);
            await page.getByRole("button", { name: way === "saved" ? "Erneut versuchen" : "Verwerfen" }).click();
            await page.locator(".k2-unsaved").waitFor({ state: "detached" });
            await settled(page);
            const after = await look(page);
            expect(after.line).toBe(high(screen));
            expect(still(after)).toEqual(still(changed));
            await count(page, 1);
            const before = await look(page);
            expect(still(before)).toEqual(still(after));
            await refuse(page, reason);
            await hits(page);
            await save();
            const failed = await look(page);
            expect(still(failed)).toEqual(still(before));
            expect(failed.cut).toEqual([]);
            expect(failed.buttons[0]!.bottom).toBe(before.buttons[0]!.bottom);
            await page.mouse.click(...centre(before.buttons[0]!));
            await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") === null);
            expect(await hits(page)).toEqual(["save", "save"]);
          });
    }, 60_000);

// The low line is for a bar that stands in the foot itself. In an element of the application's own it keeps the height it
// had before there was a low line, and the whole reason of a failed save stands in the dialog.
for (const [screen, heights] of [
  [mouse, { open: 76, failed: 160 }],
  [phone, { open: 128, failed: 200 }],
] as const)
  for (const wrap of ["div", "form"] as const)
    test(`${named(screen)}: a bar inside a <${wrap}> of the application shows the reason of a failed save from its first word`, async () => {
      await open(screen, { wrap }, async (page) => {
        expect((await look(page)).line).toBe(heights.open);
        for (const changes of [1, 12]) {
          await count(page, changes);
          const now = await look(page);
          expect(now.line).toBe(heights.open);
          expect(now.cut).toEqual([]);
        }
        await shoot(page, `${screen.width}-${wrap}-12`);
        await refuse(page, long);
        await page.mouse.click(...centre((await look(page)).buttons[0]!));
        await page.getByText(`Nicht gespeichert: ${long}`).waitFor();
        await settled(page);
        const failed = await look(page);
        await shoot(page, `${screen.width}-${wrap}-failed`);
        expect(failed.line).toBe(heights.failed);
        expect(failed.cut).toEqual([]);
        // the red sign, the reason's first letter and its box stand in the foot, and the rest scrolls into view
        const reason = await page.locator(".k2-unsaved-why").evaluate((why) => {
          const foot = why.closest('[data-slot="foot"] > .k2-bar')!.getBoundingClientRect();
          const letter = document.createRange();
          letter.setStart(why.firstChild!, 0);
          letter.setEnd(why.firstChild!, 1);
          const inside = ({ left, right, top, bottom }: DOMRect) =>
            left >= foot.left && right <= foot.right && top >= foot.top && bottom <= foot.bottom;
          return {
            parts: [document.querySelector(".k2-bars-bad")!, why, letter].map((part) => inside(part.getBoundingClientRect())),
            wide: why.scrollWidth - why.clientWidth,
          };
        });
        expect(reason).toEqual({ parts: [true, true, true], wide: 0 });
      });
    }, 30_000);

test("another button inside an element of the application keeps its size beside the line, and the line its height", async () => {
  await open(mouse, { wrap: "more", more: ["Exportieren"] }, async (page) => {
    for (const changes of [0, 1, 1000]) {
      await count(page, changes);
      const now = await look(page);
      expect(now.line).toBe(high(mouse));
      expect(now.cut).toEqual([]);
      const own = now.buttons.at(-1)!;
      expect(own.bottom - own.top).toBe(36);
    }
  });
}, 30_000);

const words = "3 ausgewählt";
const sentence = "3 ausgewählt, zwei davon haben den Zugriff schon über ihre Gruppe und behalten ihn";
for (const screen of [mouse, tablet, phone])
  test(`${named(screen)}: words at the start of the foot leave the line its height, and the first change moves nothing`, async () => {
    for (const wide of [false, true])
      for (const setup of [{ status: words }, { status: sentence }, { aside: "Aus einer Liste" }])
        for (const show of [false, true])
          await open(screen, { rows: 6, wide, show, ...setup }, async (page) => {
            const name = `${screen.width}${wide ? "-wide" : ""}${show ? "-show" : ""}-${setup.aside ? "aside" : setup.status === words ? "status" : "sentence"}`;
            const first = await look(page);
            // on a sheet the words have a row of their own
            if (screen !== phone && (wide || setup.status === words)) {
              expect(first.line).toBe(high(screen));
              expect(Math.abs(centre(first.start!)[1] - centre(first.buttons[0]!)[1])).toBeLessThanOrEqual(0.5);
            }
            await shoot(page, `${name}-0`);
            for (const changes of [1, 12, 1000]) {
              await count(page, changes);
              const now = await look(page);
              expect(now.line).toBe(first.line);
              expect(still(now)).toEqual(still(first));
              expect(now.start).toEqual(first.start);
              expect(now.cut).toEqual([]);
              // the words of the line stay as well
              if (!show)
                expect(
                  await page
                    .locator(".k2-unsaved-text")
                    .first()
                    .evaluate((text) => text.clientWidth),
                ).toBeGreaterThan(40);
              await shoot(page, `${name}-${changes}`);
            }
            const before = await look(page);
            await refuse(page, long);
            await page.mouse.click(...centre(before.buttons[0]!));
            await page.getByText(`Nicht gespeichert: ${long}`).waitFor();
            await settled(page);
            const failed = await look(page);
            await shoot(page, `${name}-failed`);
            expect(still(failed)).toEqual(still(before));
            expect(failed.buttons[0]!.bottom).toBe(before.buttons[0]!.bottom);
            // the words stay level with the buttons (where they stand above the line, they rise with it)
            if (first.line === high(screen)) expect(failed.start).toEqual(before.start);
            await page.getByRole("button", { name: "Verwerfen" }).click();
            await settled(page);
            expect(await look(page)).toEqual(first);
          });
  }, 90_000);

// Where the foot holds more than the line, the line is one of its rows. Every row is as high while nothing is open as
// with changes, so whatever stands together there, and wherever it wraps, the foot, its buttons and the content stay.
// One dialog gets them all one after the other, so each but the first comes while the person's field has the focus.
const feet: Setup[] = [words, undefined, sentence].flatMap((status) =>
  [undefined, "Aus einer Liste"].flatMap((aside) =>
    [
      ["Exportieren"],
      [],
      ["Ausgewählte als Tabelle exportieren"],
      ["Exportieren", "Kopie"],
      ["Alle Personen auswählen", "Ausgewählte als Tabelle exportieren"],
    ].map((more) => ({ status, aside, more, idle: undefined })),
  ),
);
// words of the application in place of its button
feet.push({ status: words, aside: undefined, more: ["Ausgewählte als Tabelle exportieren"], idle: "Alles gespeichert" });
const desk: Screen = { ...mouse, touch: true };
const narrow: Screen = { width: 390, height: 844 };
for (const [screen, wide] of [
  [mouse, false],
  [mouse, true],
  [desk, false],
  [desk, true],
  [narrow, false],
  [phone, false],
] as const)
  test(`${named(screen)}${wide ? ", wide" : ""}: whatever stands in the foot, it is the same with nothing open, with changes, while it saves and after`, async () => {
    await open(screen, { ...feet[0], rows: 6, wide }, async (page) => {
      // at last some of them under content that is scrolled to its end, which any other height of the foot would move
      const all = [...feet.map((foot) => ({ foot, rows: 6 })), ...feet.slice(0, 5).map((foot) => ({ foot, rows: 24 }))];
      for (const [index, { foot, rows }] of all.entries()) {
        await page.evaluate(
          (next) => {
            window.__k2Line!.takes(0);
            window.__k2Line!.setup(next.foot);
            window.__k2Line!.rows(next.rows);
          },
          { foot, rows },
        );
        await settled(page);
        await page.locator(".k2-dialog-body").evaluate((body, end) => {
          body.scrollTop = end ? body.scrollHeight : 0;
        }, rows === 24);
        await settled(page);
        const content = () =>
          page.locator(".k2-dialog-body").evaluate((body) => [body.clientHeight, body.scrollHeight, Math.round(body.scrollTop)]);
        const first = { ...(await look(page)), content: await content() };
        /** The state's name stands in both, so a failure says which foot and state it is. */
        const same = async (state: string, line: number) => {
          const now = await look(page);
          const own = foot.idle ? 0 : 1;
          const seen = (at: Look, mine: number) => ({
            state,
            foot,
            rows,
            box: at.foot,
            still: still(at),
            start: at.start,
            // the buttons that are not the line's, and the height and the end of the line's last one
            others: at.buttons.slice(mine),
            last: foot.idle ? undefined : { ...at.buttons[0]!, left: 0 },
            cut: at.cut,
          });
          expect({ ...seen(now, line || own), content: await content() }).toEqual({
            ...seen({ ...first, cut: [] }, own),
            content: first.content,
          });
        };
        if (index === 0) await shoot(page, `${screen.width}${screen.touch ? "-touch" : ""}${wide ? "-wide" : ""}-foot-0`);
        await same("nothing open", 0);
        await count(page, 1);
        if (index === 0) await shoot(page, `${screen.width}${screen.touch ? "-touch" : ""}${wide ? "-wide" : ""}-foot-1`);
        await same("1 change", 2);
        await count(page, 1000);
        await same("1,000 changes", 2);
        await page.evaluate(() => window.__k2Line!.setup({ show: true }));
        await settled(page);
        await same("1,000 changes as a button", 3);
        await page.evaluate(() => {
          window.__k2Line!.setup({ show: false });
          window.__k2Line!.takes(null);
        });
        await page.getByRole("button", { name: "Speichern" }).click();
        await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") !== null);
        await same("saving", 2);
        await page.evaluate(() => window.__k2Line!.takes(0));
        await page.locator(".k2-unsaved").waitFor({ state: "detached" });
        await settled(page);
        await same("saved", 0);
        await count(page, 1);
        await page.getByRole("button", { name: "Verwerfen" }).click();
        await settled(page);
        await same("discarded", 0);
      }
    });
  }, 120_000);

test("between the smallest phone and the widest every number keeps the line in one row, also as a button", async () => {
  for (const width of [320, 340, 360, 375, 400, 430])
    for (const locale of ["de", "en"] as const)
      await open({ width, height: 740, touch: true }, { locale, show: true }, async (page) => {
        const first = await look(page);
        for (const changes of [1, 123, 1000]) {
          await count(page, changes);
          const now = await look(page);
          expect(now.cut).toEqual([]);
          expect(now.line).toBe(52);
          expect(still(now)).toEqual(still(first));
        }
      });
}, 60_000);

/** The name of what has the focus. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (!element || element === document.body) return "the page";
    if (element.matches(".k2-dialog")) return "the dialog";
    return element.getAttribute("name") ?? element.textContent?.trim() ?? "";
  });

for (const screen of [mouse, phone])
  test(`${named(screen)}: typing the first change and taking it back moves nothing in any frame, and the focus stays`, async () => {
    await open(screen, {}, async (page) => {
      await page.getByRole("textbox", { name: "Notiz" }).focus();
      await settled(page);
      const before = await look(page);
      // settled: every frame from here on is the subject
      await page.evaluate(() => {
        const seen: string[] = [];
        Reflect.set(window, "__k2Seen", seen);
        const watch = () => {
          const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          const foot = top('.k2-dialog > [data-slot="foot"] > .k2-bar');
          const at = [top(".k2-dialog")?.top, top(".k2-dialog-body .k2-row")?.top, foot?.top, foot?.height].map((value) =>
            Math.round((value ?? 0) * 10),
          );
          const state = at.join(" ");
          if (!seen.includes(state)) seen.push(state);
          requestAnimationFrame(watch);
        };
        watch();
      });
      for (let round = 0; round < 3; round++) {
        await page.keyboard.type("ab");
        await page.keyboard.press("Backspace");
        await page.keyboard.press("Backspace");
      }
      await settled(page);
      expect(await page.evaluate(() => (Reflect.get(window, "__k2Seen") as string[]).length)).toBe(1);
      expect(await look(page)).toEqual(before);
      expect(await page.getByRole("textbox", { name: "Notiz" }).evaluate((field) => field === document.activeElement)).toBe(true);
    });
  }, 30_000);

test("the focus never falls to the page when a part of the line leaves with it", async () => {
  await open(mouse, { show: true }, async (page) => {
    const note = page.getByRole("textbox", { name: "Notiz" });
    const act = (name: string | RegExp) => page.locator(".k2-dialog").getByRole("button", { name });
    // discarding goes back to the field
    await note.fill("bis Freitag");
    await act("Verwerfen").focus();
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await note.evaluate((field) => field === document.activeElement)).toBe(true);
    // a save that takes the changes away
    await note.fill("bis Freitag");
    await act("Speichern").focus();
    await page.keyboard.press("Enter");
    await page.locator(".k2-unsaved").waitFor({ state: "detached" });
    await settled(page);
    expect(await note.evaluate((field) => field === document.activeElement)).toBe(true);
    // the last change taken back elsewhere while a save runs that then fails
    await count(page, 1);
    await refuse(page, short);
    await page.evaluate(() => window.__k2Line!.takes(200));
    await act("Speichern").focus();
    await page.keyboard.press("Enter");
    await count(page, 0);
    await page.locator(".k2-unsaved").waitFor({ state: "detached" });
    await settled(page);
    expect(await focused(page)).toBe("note");
    // the first change comes from elsewhere while the focus is on "Schließen"
    await act("Schließen").last().focus();
    await count(page, 3);
    expect(await focused(page)).toBe("the dialog");
    // the reason takes the place of the number that had the focus
    await act(/zeigen/).focus();
    await page.evaluate((reason) => window.__k2Line!.report(reason), short);
    await settled(page);
    expect(await focused(page)).toBe("Erneut versuchen");
  });
}, 30_000);

/** What had the focus leaves the page, as a search result does that was pressed: the focus falls to the page. */
const loseFocus = async (page: Page, selector: string) => {
  await page.evaluate((selector) => {
    const result = document.createElement("button");
    document.querySelector(selector)!.append(result);
    result.focus();
    result.remove();
  }, selector);
  await settled(page);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
};

// The bar listens from the dialog's opening on, so it hears the key before the dialog does.
for (const screen of [mouse, phone])
  test(`${named(screen)}: Escape is the dialog's, also when the focus has fallen to the page: it asks once, and the changes stay`, async () => {
    for (const wrap of [undefined, "div"] as const)
      for (const changes of [1, 12])
        for (const lost of [true, false])
          await open(screen, { asks: true, wrap }, async (page) => {
            const kept = async () => {
              expect(await page.locator(".k2-unsaved .k2-bars-count").innerText()).toBe(`${changes}`);
            };
            await count(page, changes);
            await page.getByRole("textbox", { name: "Notiz" }).focus();
            if (lost) await loseFocus(page, ".k2-dialog-body");
            await page.keyboard.press("Escape");
            const question = page.locator(".k2-dialog[data-alert]");
            await question.first().waitFor({ state: "visible" });
            await settled(page);
            expect(await question.locator(".k2-dialog-title").allInnerTexts()).toEqual(["Ohne Speichern schließen?"]);
            // Escape answers the question with no
            await page.keyboard.press("Escape");
            await question.waitFor({ state: "detached" });
            await settled(page);
            await kept();
            // and while a save runs the changes stay as well
            await page.evaluate(() => window.__k2Line!.takes(null));
            await page.getByRole("button", { name: "Speichern" }).click();
            await page.waitForFunction(() => document.querySelector(".k2-unsaved .k2-btn[aria-busy='true']") !== null);
            if (lost) await loseFocus(page, ".k2-dialog-body");
            await page.keyboard.press("Escape");
            await settled(page);
            await kept();
            expect(await hits(page)).toEqual(["save"]);
          });
  }, 60_000);

test("Escape closes what is open above a page and leaves the page's change alone, also when the focus has fallen to the page", async () => {
  await open(mouse, { page: true }, async (page) => {
    await count(page, 1);
    const bar = page.locator(".k2-unsaved");
    await page.getByRole("button", { name: "Hinweis" }).click();
    const dialog = page.getByRole("dialog", { name: "Hinweis" });
    await dialog.waitFor({ state: "visible" });
    await settled(page);
    await loseFocus(page, ".k2-dialog-body");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await bar.count()).toBe(1);
    await page.getByRole("button", { name: "Mehr" }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor({ state: "visible" });
    await settled(page);
    await loseFocus(page, "[role=menu]");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    expect(await bar.count()).toBe(1);
    expect(await hits(page)).toEqual([]);
    // with nothing above it the page's bar has the key again
    await loseFocus(page, "#root");
    await page.keyboard.press("Escape");
    await bar.waitFor({ state: "detached" });
    expect(await hits(page)).toEqual(["discard"]);
  });
}, 30_000);

test("the number and its words are one button with onShow, and a screen reader hears the number once", async () => {
  await open(mouse, { show: true }, async (page) => {
    const heard = () => page.locator('[data-k2-news="polite"]').allInnerTexts();
    await page.evaluate(() => {
      const said: string[] = [];
      Reflect.set(window, "__k2Said", said);
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if ((node.parentElement ?? document.body).closest("[aria-live='polite'], [role='status']") && node.textContent)
              said.push(node.textContent);
      }).observe(document.body, { childList: true, subtree: true });
    });
    for (const changes of [1, 2, 3, 12]) await count(page, changes);
    await page.waitForFunction(() => (Reflect.get(window, "__k2Said") as string[]).length > 0);
    await count(page, 13);
    await settled(page);
    expect(await page.evaluate(() => Reflect.get(window, "__k2Said"))).toEqual(["1 ungespeicherte Änderung"]);
    expect((await heard()).length).toBeLessThanOrEqual(1);
    const show = page.getByRole("button", { name: "13 Änderungen offen, zeigen, was sich ändert" });
    await show.click();
    expect(await hits(page)).toEqual(["show"]);
  });
  // without it the number is no control
  await open(mouse, {}, async (page) => {
    await count(page, 2);
    expect(await page.locator(".k2-unsaved button").count()).toBe(2);
  });
}, 30_000);

test("on a page the bar floats as before: nothing stands there for idle, and the number can be a button", async () => {
  for (const screen of [mouse, phone])
    await open(screen, { page: true, show: true }, async (page) => {
      expect(await page.getByRole("button", { name: "Schließen" }).count()).toBe(0);
      await count(page, 12);
      const bar = (await page.locator(".k2-unsaved").boundingBox())!;
      expect(bar.height).toBe(screen.touch ? 52 : 48);
      const show = (await page.locator(".k2-unsaved-show").boundingBox())!;
      expect(show.height).toBe(screen.touch ? 44 : 36);
      expect(show.y - bar.y).toBe((bar.height - show.height) / 2);
      await shoot(page, `${screen.width}-page-show`);
      await page.locator(".k2-unsaved-show").click();
      expect(await hits(page)).toEqual(["show"]);
    });
}, 30_000);

test("a workspace for touch keeps the low line, and the safe area of the screen stays free below it", async () => {
  await open(phone, { touch: true }, async (page) => {
    const first = await look(page);
    expect(first.line).toBe(52);
    await count(page, 1000);
    const now = await look(page);
    expect(now.line).toBe(52);
    expect(now.cut).toEqual([]);
    expect(still(now)).toEqual(still(first));
    await shoot(page, "390-workspace-1000");
  });
  await open(
    phone,
    {},
    async (page) => {
      await count(page, 12);
      const { line, foot } = await look(page);
      expect(line).toBe(52);
      expect(844 - foot.bottom).toBe(34);
      await shoot(page, "390-safe-area");
    },
    "",
    css.replaceAll("env(safe-area-inset-bottom)", "34px"),
  );
}, 30_000);
