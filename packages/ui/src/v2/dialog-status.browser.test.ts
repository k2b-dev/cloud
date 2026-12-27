import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-status.client";
import { measureV2Layout } from "./testing";

// A dialog's status (Dialog status, test/v2-dialog-status.client.tsx): a short one stands beside the buttons and the
// foot keeps the height of one without a status; one that does not fit beside them takes a line of its own above them, from the
// foot's text edge to its end, and the buttons keep their place at the end of the line under it. While the status
// changes the dialog keeps its top, so the content and the amount a person types in stay where they are: the dialog
// grows down as far as its air allows, then the content gives room and scrolls, never past the end of the field that
// has the focus; where even that does not fit, the dialog moves up, and only then does the content scroll as little
// as shows the whole field. A sheet stays where it stands (growing would move its top and the field under the
// finger), so its content gives the room. A window that changes size lays the dialog out anew, inside it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

const long =
  "Die Zahlung deckt die Rechnung nicht ganz: Es bleiben 120,00 € offen, die als Teilzahlung bei Holzwerk Brandt stehen bleiben.";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-status.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, height: number, run: (page: Page) => Promise<void>, wide = false) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${wide ? " data-wide" : ""}><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The fields: the amount at the content's start, the purpose further down. */
const amount = 0;
const purpose = 1;

const read = (page: Page, which = amount) =>
  page.evaluate((which) => {
    const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
    const body = dialog.querySelector<HTMLElement>(".k2-dialog-body")!;
    const foot = dialog.querySelector<HTMLElement>('[data-slot="foot"] > .k2-bar')!;
    const status = foot.querySelector<HTMLElement>('[role="status"]')!;
    const buttons = foot.querySelector<HTMLElement>(".k2-bar-end")!;
    const input = body.querySelectorAll<HTMLInputElement>("input")[which]!;
    const box = (element: HTMLElement) => element.getBoundingClientRect();
    const at = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return [rect.left, rect.top, rect.width, rect.height].map((value) => Math.round(value)).join(" ");
    };
    const edge = Number.parseFloat(getComputedStyle(foot).paddingInlineStart);
    const field = box(input);
    const shown = box(body);
    return {
      foot: Math.round(box(foot).height),
      // the height of a foot with its buttons alone: one edge above and one below them
      plain: buttons.getBoundingClientRect().height + 2 * Number.parseFloat(getComputedStyle(foot).getPropertyValue("--k2-edge")),
      // the status starts on the foot's text edge
      start: Math.round(box(status).left - box(foot).left - edge),
      beside:
        box(status).right <= box(buttons).left &&
        Math.abs(box(status).top + box(status).height / 2 - (box(buttons).top + box(buttons).height / 2)) <= 1,
      above: box(status).bottom <= box(buttons).top,
      // the status's line reaches the end of the foot's text; the buttons end there
      statusEnd: Math.round(box(foot).right - edge - box(status).right),
      buttonsEnd: Math.round(box(foot).right - edge - box(buttons).right),
      // the lines its text takes (the status itself is as tall as the bar's line of controls)
      lines: (() => {
        const range = document.createRange();
        range.selectNodeContents(status);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      })(),
      text: status.innerText,
      dialog: { left: Math.round(box(dialog).left), top: Math.round(box(dialog).top), width: Math.round(box(dialog).width) },
      height: Math.round(box(dialog).height),
      bottom: Math.round(box(dialog).bottom),
      content: Math.round(shown.top),
      field: at(input),
      buttons: [...buttons.querySelectorAll(".k2-btn")].map(at),
      // the field a person types in stays whole in sight: inside the content's window and the page's, nothing over it
      whole:
        field.top >= shown.top - 0.5 &&
        field.bottom <= shown.bottom + 0.5 &&
        field.bottom <= window.innerHeight + 0.5 &&
        input.contains(document.elementFromPoint(field.left + field.width / 2, field.top + field.height / 2)),
      // the foot stays whole in the window
      footShown: box(foot).bottom <= window.innerHeight + 0.5 && box(foot).top >= 0,
      more: dialog.getAttribute("data-more"),
      scrolled: Math.round(body.scrollTop),
    };
  }, which);

/** Focuses a field, sets the long status, and types into the field while the status is long. */
const typeWhileLong = async (page: Page, which = amount) => {
  const input = page.locator(".k2-dialog-body input").nth(which);
  const before = await input.inputValue();
  await input.focus();
  await page.evaluate((text) => window.__k2SetStatus!(text), long);
  await settled(page);
  const wrapped = await read(page, which);
  await typeInto(page, which, `${before}5`);
  return wrapped;
};
const typeInto = async (page: Page, which: number, expected: string) => {
  const input = page.locator(".k2-dialog-body input").nth(which);
  await page.keyboard.press("End");
  await page.keyboard.type("5");
  expect(await input.inputValue()).toBe(expected);
  expect(await input.evaluate((element) => document.activeElement === element)).toBe(true);
};

for (const width of [1440, 390])
  test(`${width} px: a short status stands beside the buttons (on the sheet above them), a long one on a line of its own above them`, async () => {
    await withPage(width, 800, async (page) => {
      const short = await read(page);
      const sheet = width < 1024;
      expect(short).toMatchObject({ text: "Restbetrag 0,00 €", start: 0, beside: !sheet, above: sheet, buttonsEnd: 0, lines: 1 });
      if (sheet) expect(short.foot).toBeGreaterThan(short.plain);
      else expect(short.foot).toBe(short.plain);
      const wrapped = await typeWhileLong(page);
      expect(wrapped).toMatchObject({ text: long, start: 0, beside: false, above: true, buttonsEnd: 0, whole: true, footShown: true });
      // as wide as the foot's text: it ends where the buttons end, or wraps before
      expect(wrapped.statusEnd).toBeGreaterThanOrEqual(0);
      expect(wrapped.statusEnd).toBeLessThanOrEqual(width < 1024 ? 40 : 0);
      expect(wrapped.foot).toBeGreaterThan(wrapped.plain);
      // the dialog keeps its top and is not centred again: the content and the amount stay where they were
      expect(wrapped.dialog).toEqual(short.dialog);
      expect(wrapped.content).toBe(short.content);
      expect(wrapped.field).toBe(short.field);
      const grown = wrapped.foot - short.foot;
      if (width >= 1024) {
        // the dialog grows down by the status's lines, the content keeps its height and does not scroll
        expect(wrapped.height).toBe(short.height + grown);
        expect(wrapped.more).toBeNull();
      } else {
        // the sheet keeps its bottom on the window's: the words under the amount give the room and scroll
        expect(wrapped.bottom).toBe(short.bottom);
        expect(wrapped.height).toBe(short.height);
        expect(wrapped.more).toBe("below");
        // the sheet's buttons keep their 48 px, their size and their place
        expect(wrapped.buttons).toEqual(short.buttons);
        expect(short.buttons.map((at) => at.split(" ")[3])).toEqual(["48", "48"]);
      }
      // back to a short one: the foot has its height again, and everything stands as it stood
      await page.evaluate(() => window.__k2SetStatus!("Restbetrag 0,00 €"));
      await settled(page);
      const again = await read(page);
      expect(again.foot).toBe(short.foot);
      expect({ ...again, field: undefined }).toEqual({ ...short, field: undefined });
      expect(again.more).toBeNull();
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("1440 px, a short window: the dialog keeps its top, the content gives room down to the field, which stays whole", async () => {
  await withPage(1440, 360, async (page) => {
    const short = await read(page);
    const wrapped = await typeWhileLong(page);
    expect(wrapped).toMatchObject({ whole: true, footShown: true, above: true });
    expect(wrapped.dialog).toEqual(short.dialog);
    expect(wrapped.content).toBe(short.content);
    expect(wrapped.field).toBe(short.field);
    // its air under it ran out: the dialog ends 32 px above the window's bottom, and the content scrolls
    expect(wrapped.bottom).toBeLessThanOrEqual(360 - 32);
    expect(wrapped.more).toBe("below");
    await page.evaluate(() => window.__k2SetStatus!("Restbetrag 0,00 €"));
    await settled(page);
    const again = await read(page);
    expect(again.dialog).toEqual(short.dialog);
    expect(again.height).toBe(short.height);
  });
}, 20_000);

// A field further down, where the content cannot keep room down to it without the dialog moving: the dialog moves up as
// far as it must (within 32 px of the window), and only what is still missing the content scrolls, as little as shows
// the whole field.
test("1440 px, a field further down: the dialog moves up as far as it must, the field stays whole and takes the keys", async () => {
  await withPage(1440, 800, async (page) => {
    // how much the long status grows the foot
    const at = await read(page);
    await page.evaluate((text) => window.__k2SetStatus!(text), long);
    await settled(page);
    const grown = (await read(page)).foot - at.foot;
    await page.evaluate(() => window.__k2SetStatus!("Restbetrag 0,00 €"));
    await settled(page);
    // a window with half that growth (and 1 px) of air under the dialog beyond its 32: the purpose is the content's
    // last part, so the content cannot give room down to it; the dialog moves up by the rest, and the whole growth fits
    const height = at.height + 2 * 32 + grown + 2;
    await page.setViewportSize({ width: 1440, height });
    await settled(page);
    const short = await read(page, purpose);
    const wrapped = await typeWhileLong(page, purpose);
    expect(wrapped).toMatchObject({ whole: true, footShown: true, above: true });
    expect(wrapped.dialog.top).toBeLessThan(short.dialog.top);
    expect(wrapped.dialog.top).toBeGreaterThanOrEqual(32);
    expect(wrapped.bottom).toBeLessThanOrEqual(height - 32);
    // it moved up by what the content could not give, so the content did not scroll
    expect(wrapped.scrolled).toBe(short.scrolled);
  });
}, 20_000);

test("1440 px, a field further down in a short window: the content scrolls as little as shows the whole field", async () => {
  await withPage(1440, 360, async (page) => {
    await page.locator(".k2-dialog-body input").nth(purpose).focus();
    await settled(page);
    const short = await read(page, purpose);
    const wrapped = await typeWhileLong(page, purpose);
    expect(wrapped).toMatchObject({ whole: true, footShown: true, above: true });
    expect(wrapped.dialog.top).toBeGreaterThanOrEqual(32);
    expect(wrapped.bottom).toBeLessThanOrEqual(360 - 32);
    // the field's end stands on the content's end: scrolled as far as it needs, not further
    expect(wrapped.scrolled).toBeGreaterThan(short.scrolled);
    await settled(page);
    const gap = await page.evaluate(() => {
      const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
      const input = body.querySelectorAll("input")[1]!;
      return Math.round(body.getBoundingClientRect().top + body.clientHeight - input.getBoundingClientRect().bottom);
    });
    expect(Math.abs(gap)).toBeLessThanOrEqual(1);
  });
}, 20_000);

// The sheet stays where it stands, also for a field further down: its content gives the room and scrolls as little as
// shows the field.
test("390 px, a field further down: the sheet keeps its box, its content scrolls as little as shows the field", async () => {
  await withPage(390, 800, async (page) => {
    const short = await read(page, purpose);
    const wrapped = await typeWhileLong(page, purpose);
    expect(wrapped).toMatchObject({ whole: true, footShown: true, above: true });
    expect({ dialog: wrapped.dialog, height: wrapped.height, bottom: wrapped.bottom, content: wrapped.content }).toEqual({
      dialog: short.dialog,
      height: short.height,
      bottom: short.bottom,
      content: short.content,
    });
  });
}, 20_000);

// A window that gets shorter while a long status is kept: the dialog is laid out anew inside it, its foot in the
// window, the field whole and still taking the keys.
test("1440 px, the window gets shorter while the status is long: the dialog stands inside it, the field stays whole", async () => {
  await withPage(1440, 800, async (page) => {
    await typeWhileLong(page);
    await page.setViewportSize({ width: 1440, height: 360 });
    await settled(page);
    const shorter = await read(page);
    expect(shorter).toMatchObject({ whole: true, footShown: true, above: true });
    expect(shorter.dialog.top).toBeGreaterThanOrEqual(32);
    expect(shorter.bottom).toBeLessThanOrEqual(360 - 32);
    await typeInto(page, amount, "1.240,5055");
  });
}, 20_000);

// The same with the field further down and a window that shrinks in steps: at every step the field is whole.
test("1440 px, a field further down and a window that shrinks in steps: the field stays whole at every step", async () => {
  await withPage(1440, 800, async (page) => {
    await typeWhileLong(page, purpose);
    let typed = "RE-2611-0425";
    for (const height of [640, 520, 440, 360]) {
      await page.setViewportSize({ width: 1440, height });
      await settled(page);
      const now = await read(page, purpose);
      expect({ window: height, ...now }).toMatchObject({ window: height, whole: true, footShown: true });
      expect(now.bottom).toBeLessThanOrEqual(height - 32);
      typed += "5";
      await typeInto(page, purpose, typed);
    }
  });
}, 20_000);

// The rule for a dialog with picture cards: words that come, grow to two lines and go leave the content its height and
// its scroll place, so every card and field stands where it stood, and none is covered.
const steps = [
  ["one line", "Die Zahlung ging nicht durch."],
  ["two lines", "Die Zahlung ging nicht durch, weil die Bank gerade nicht erreichbar ist. Versuche es später."],
  ["two lines", "The payment did not go through, because the bank cannot be reached at the moment. Try again later."],
  ["gone", undefined],
] as const;
test("390 px: an error under the field in use comes into view when the foot grows with it", () =>
  withPage(390, 420, async (page) => {
    await page.locator(".k2-dialog-body input:not([type=radio])").nth(purpose).focus();
    await page.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, body.scrollHeight));
    await settled(page);
    // longer than the two lines the sheet keeps for its words: the content gives room while the error adds its line
    await page.evaluate((words) => window.__k2Refuse!("Dieser Verwendungszweck ist schon vergeben.", `${words} ${words}`), long);
    await settled(page);
    const below = await page.evaluate(() => {
      const body = document.querySelector(".k2-dialog-body")!.getBoundingClientRect();
      return document.querySelector(".k2-field-message[data-error]")!.getBoundingClientRect().bottom - body.bottom;
    });
    expect(below).toBeLessThanOrEqual(0.5);
  }));

for (const [width, height, last] of [
  [1440, 900, false],
  [1440, 400, true],
  [390, 844, false],
  [390, 420, true],
] as const)
  test(`${width} × ${height} px, a wide dialog: words in the foot come, grow and go, and no field moves or is covered`, async () => {
    await withPage(
      width,
      height,
      async (page) => {
        const field = page.locator(".k2-dialog-body input:not([type=radio])").nth(last ? purpose : amount);
        await field.focus();
        // WebKit scrolls a focused field only partly into view
        if (last) await page.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, body.scrollHeight));
        const places = async () => {
          await settled(page);
          return page.evaluate(() => {
            const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
            const shown = body.getBoundingClientRect();
            const place = (element: Element) => {
              const box = element.getBoundingClientRect();
              return [box.left, box.top, box.width, box.height].map((value) => Math.round(value * 10) / 10).join(" ");
            };
            const focused = document.activeElement!.getBoundingClientRect();
            return {
              dialog: place(document.querySelector(".k2-dialog")!),
              content: place(body),
              scrolled: body.scrollTop,
              scrolls: body.scrollHeight > body.clientHeight + 1,
              parts: [...body.querySelectorAll(".k2-tile-button, .k2-field, .k2-input, .k2-text")].map(place),
              buttons: [...document.querySelectorAll('[data-slot="foot"] .k2-btn')].map(place),
              whole: focused.top >= shown.top && focused.bottom <= shown.bottom,
            };
          });
        };
        const before = await places();
        // the low windows are the hard case: the content scrolls, and the field in use is its last
        expect(before).toMatchObject({ scrolls: last, whole: true });
        if (last) expect(before.scrolled).toBeGreaterThan(0);
        for (const [name, words] of steps) {
          await page.evaluate((text) => window.__k2SetToned!(text), words);
          expect({ step: name, ...(await places()) }).toEqual({ step: name, ...before });
          const status = page.getByRole("dialog").getByRole("status");
          expect(await status.innerText()).toBe(words ?? "");
          if (!words) continue;
          const lines = await status.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const foot = element.parentElement!.getBoundingClientRect();
            const box = range.getBoundingClientRect();
            return { count: Math.round(box.height / 20), inside: box.top >= foot.top && box.bottom <= foot.bottom };
          });
          expect(lines).toEqual({ count: name === "two lines" ? 2 : 1, inside: true });
        }
        expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
      },
      true,
    );
  }, 20_000);

// However long the words are, they never lie over a button or behind one: a click anywhere on it reaches it, and every
// word can be read.
const wordy = {
  de: `${long} ${long}`,
  en: "The payment does not cover the whole invoice. An amount of 120.00 € stays open and is kept as a part payment. Send a reminder when it is not paid within the next two weeks.",
};
for (const width of [1440, 390])
  for (const wide of [true, false])
    test(`${width} px, ${wide ? "a wide" : "a regular"} dialog: long words stand clear of the buttons, and each can be pressed over its whole area`, async () => {
      await withPage(
        width,
        844,
        async (page) => {
          for (const lang of ["de", "en"] as const)
            for (const kind of ["__k2SetStatus", "__k2SetToned", "__k2SetQuoted"] as const) {
              await page.evaluate(([kind, text]) => window[kind]!(text), [kind, wordy[lang]] as const);
              await settled(page);
              const found = await page.evaluate(() => {
                const foot = document.querySelector('.k2-dialog > [data-slot="foot"] > .k2-bar')!;
                const words = foot.querySelector(".k2-dialog-status")!;
                const range = document.createRange();
                range.selectNodeContents(words);
                const rects = [...range.getClientRects()];
                return {
                  lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
                  behind: [...foot.querySelectorAll<HTMLElement>(".k2-btn")].flatMap((button) => {
                    const box = button.getBoundingClientRect();
                    return rects.some(
                      (rect) =>
                        rect.left < box.right - 0.5 &&
                        box.left < rect.right - 0.5 &&
                        rect.top < box.bottom - 0.5 &&
                        box.top < rect.bottom - 0.5,
                    )
                      ? [button.textContent]
                      : [];
                  }),
                  covered: [...foot.querySelectorAll<HTMLElement>(".k2-btn")].flatMap((button) => {
                    const box = button.getBoundingClientRect();
                    // the corners are round, so the points keep a little off them
                    return [0.1, 0.3, 0.5, 0.7, 0.9]
                      .flatMap((x) => [0.1, 0.5, 0.9].map((y) => [box.left + box.width * x, box.top + box.height * y] as const))
                      .filter(([x, y]) => !button.contains(document.elementFromPoint(x, y)))
                      .map(([x, y]) => `${button.textContent} at ${Math.round(x)} ${Math.round(y)}`);
                  }),
                };
              });
              const { lines, behind, covered } = found;
              expect({ lang, kind, several: lines > 1, behind, covered }).toEqual({ lang, kind, several: true, behind: [], covered: [] });
            }
        },
        wide,
      );
    }, 20_000);

// A status a screen gives in its tone (a `Text`, such as a failed save) wraps as plain words do: it is never cut.
for (const width of [1440, 390])
  test(`${width} px: a long status in a Text wraps on its own line and stays whole`, async () => {
    await withPage(width, 800, async (page) => {
      await page.evaluate((text) => window.__k2SetToned!(text), long);
      await settled(page);
      const words = await page.evaluate(() => {
        const text = document.querySelector<HTMLElement>('[role="dialog"] [role="status"] > .k2-text')!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return {
          cut: text.scrollWidth > text.clientWidth + 0.5,
          lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size,
        };
      });
      expect(words.cut).toBe(false);
      expect(words.lines).toBeGreaterThan(1);
      const wrapped = await read(page);
      expect(wrapped).toMatchObject({ text: long, start: 0, beside: false, above: true, buttonsEnd: 0 });
    });
  }, 20_000);
