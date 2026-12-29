import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { State } from "../../test/v2-dialog-height.client";

// The height of a dialog follows its content and its foot (test/v2-dialog-height.client.tsx): content that comes last, and a
// status that changes with no field in use, make the dialog as high as one that opens like that. Only while a person is
// in a field, a status moves neither the sheet nor this field, except just as far as keeps it in sight.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
*, *::before, *::after { animation: none !important; transition: none !important; }`;
const font = readFileSync(resolve(import.meta.dir, "../../node_modules/@fontsource/onest/files/onest-latin-600-normal.woff2"));

const short = "Es fehlt: Begründung.";
const long =
  "Es fehlt noch die Begründung für diese Änderung. Ohne sie wird die Anfrage nicht gesendet, bitte ergänze sie. Die Leitung prüft sie danach zusammen mit der Buchhaltung und meldet sich bei Rückfragen.";

const many = ["Abbrechen", "Noch einmal vorbereiten", "Auf diesem Gerät speichern"];

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-height.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, height = width < 1024 ? 844 : 900, hasTouch = false) => {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", hasTouch });
  try {
    // a size set inside a size observer's own round shows here as "ResizeObserver loop"
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const open = async (page: Page, state: State) => {
  await page.evaluate((next) => window.__k2ShowDialog(next), state);
  await page.getByRole("dialog").waitFor({ state: "visible" });
  await settled(page);
};
const set = async (page: Page, change: Partial<State>) => {
  await page.evaluate((next) => window.__k2ChangeDialog(next), change);
  await page.waitForFunction(() => [...document.images].every((image) => image.complete));
  await settled(page);
};
/** Where the dialog and the field in use stand, and how much of each is out of sight. */
const read = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>(".k2-dialog")!.getBoundingClientRect();
    const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
    const end = body.getBoundingClientRect().top + body.clientHeight;
    const field = document.activeElement!.getBoundingClientRect();
    return {
      top: Math.round(dialog.top),
      height: Math.round(dialog.height),
      content: body.scrollHeight - body.clientHeight,
      field: Math.round(field.top),
      covered: Math.max(0, Math.round(field.bottom - end)),
    };
  });

const type = async (page: Page, text: string) => {
  await page.keyboard.press("End");
  await page.keyboard.type(text);
  await settled(page);
};

// ── Content that comes last sizes the dialog ─────────────────────────────────────────────────────────────────────

const loads: [name: string, start: State, steps: Partial<State>[]][] = [
  ["content and a status in one update", { fields: 1 }, [{ fields: 5, status: short }]],
  ["content and a status that wraps in one update", { fields: 1 }, [{ fields: 5, status: long }]],
  ["a status first, content later", { fields: 1 }, [{ status: long }, { fields: 5 }]],
  ["a status that leaves as the content comes", { fields: 1, status: long }, [{ fields: 5, status: undefined }]],
  ["a status first, a picture that loads later", { fields: 1 }, [{ status: long }, { picture: true }]],
  ["content that shrinks as a status comes", { fields: 5 }, [{ fields: 1, status: long }]],
  ["content that shrinks after a status", { fields: 5 }, [{ status: long }, { fields: 1 }]],
  ["a part that opens after a status", { fields: 3, group: false }, [{ status: long }, { group: true }]],
  ["a part that closes after a status", { fields: 3, group: true }, [{ status: long }, { group: false }]],
  ["buttons that need more lines", { fields: 2, status: short }, [{ buttons: many }]],
  ["buttons that go", { fields: 2 }, [{ buttons: [] }]],
  ["content, then buttons that need more lines", { fields: 1 }, [{ fields: 3 }, { buttons: many }]],
];
for (const width of [1440, 390])
  test(`${width} px: content that comes last makes the dialog as high as one that opens like that, whatever its status did`, async () => {
    await withPage(width, async (page) => {
      for (const [name, start, steps] of loads) {
        const end: State = Object.assign({}, start, ...steps);
        await open(page, end);
        await page.waitForFunction(() => [...document.images].every((image) => image.complete));
        await settled(page);
        const fresh = await read(page);
        expect({ name, content: fresh.content }).toEqual({ name, content: 0 });
        await open(page, start);
        for (const step of steps) await set(page, step);
        const now = await read(page);
        expect({ name, content: now.content, height: now.height }).toEqual({ name, content: 0, height: fresh.height });
      }
    });
  }, 40_000);

for (const width of [1440, 390])
  test(`${width} px: a font that arrives after a status sizes the dialog anew`, async () => {
    await withPage(width, async (page) => {
      await open(page, { fields: 2, letters: true });
      await set(page, { status: long });
      const before = await read(page);
      await page.addStyleTag({
        content: `@font-face { font-family: Late; size-adjust: 150%; src: url(data:font/woff2;base64,${font.toString("base64")}); }`,
      });
      await page.evaluate(() => document.fonts.load("16px Late"));
      await settled(page);
      const now = await read(page);
      expect(now.height).toBeGreaterThan(before.height);
      expect(now.content).toBe(0);
    });
  }, 20_000);

// ── A status that changes alone moves nothing ────────────────────────────────────────────────────────────────────

/** Changes only the status: the sheet keeps its box, and the field its place, or it stands just whole over the foot. */
const say = async (page: Page, status: string | undefined, name: string) => {
  const before = await read(page);
  await set(page, { status });
  const after = await read(page);
  if (page.viewportSize()!.width < 1024) expect({ name, top: after.top }).toEqual({ name, top: before.top });
  expect({ name, covered: after.covered }).toEqual({ name, covered: 0 });
  if (after.field === before.field) return;
  // it moved up, and no further than it had to: its end stands on the end of what shows of the content
  const spare = await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
    return body.getBoundingClientRect().top + body.clientHeight - document.activeElement!.getBoundingClientRect().bottom;
  });
  expect({ name, up: after.field < before.field, spare: spare <= 9 }).toEqual({ name, up: true, spare: true });
};

const statuses: [name: string, words: (string | undefined)[]][] = [
  ["comes and goes", [undefined, long, undefined]],
  ["changes to more words and back", [short, long, short]],
  ["goes", [long, undefined]],
];
const changes: Record<string, { start?: Partial<State>; change?: Partial<State>; typed?: string }> = {
  "stays the same": {},
  grew: { change: { error: true } },
  shrank: { start: { note: true }, change: { note: false } },
  "wraps as a person types": {
    typed: " und noch ein Satz, der in diesem Feld über mehrere Zeilen läuft, ohne dass jemand Enter drückt, und dann noch einer dazu.",
  },
  "gets new lines by Enter": { typed: "\nZwei\nDrei\nVier\nFünf" },
  "has a part that opened": { start: { group: false }, change: { group: true } },
};
for (const width of [1440, 390])
  for (const [content, { start, change, typed }] of Object.entries(changes))
    test(`${width} px: a status that comes, changes or goes after content that ${content} moves no field`, async () => {
      await withPage(width, async (page) => {
        // content that fits and content that scrolls, and the field in use at its start, in its middle and at its end
        for (const [fields, place] of [
          [4, 0],
          [4, 3],
          [16, 8],
          [16, 15],
        ] as const)
          for (const [status, words] of statuses) {
            const name = `field ${place + 1} of ${fields}, a status that ${status}`;
            await open(page, { fields, several: typed ? place : undefined, ...start, status: words[0] });
            const field = page.locator(".k2-dialog-body :is(input, textarea)").nth(place);
            await field.click();
            if (fields === 16) await field.evaluate((element) => element.scrollIntoView({ block: "center" }));
            if (typed) await type(page, typed);
            else await type(page, "!");
            if (change) await set(page, change);
            for (const next of words.slice(1)) await say(page, next, name);
          }
      });
    }, 60_000);

for (const width of [1440, 390])
  test(`${width} px: typed lines that wrap after a status came, and after it went, stay whole in sight, and no change of the status moves the sheet`, async () => {
    await withPage(width, async (page) => {
      for (const fields of [2, 5]) {
        await open(page, { fields, several: fields - 1 });
        await page.locator(".k2-dialog-body textarea").click();
        await type(page, "!");
        await say(page, long, `${fields} fields, first words`);
        const lines = " Ein Satz, der über mehrere Zeilen läuft, ohne dass jemand Enter drückt, und dann noch einer dazu.";
        await type(page, lines);
        expect((await read(page)).covered).toBe(0);
        await say(page, short, `${fields} fields, other words`);
        await say(page, undefined, `${fields} fields, no words`);
        await type(page, lines);
        expect((await read(page)).covered).toBe(0);
      }
    });
  }, 40_000);

for (const width of [1440, 390])
  test(`${width} px: content scrolled to its end stays there when the status goes, and other content sizes the dialog anew`, async () => {
    await withPage(width, async (page) => {
      await open(page, { fields: 16, status: long });
      await page.locator(".k2-dialog-body input").last().click();
      await page.locator(".k2-dialog-body").evaluate((body) => {
        body.scrollTop = body.scrollHeight;
      });
      await settled(page);
      const { field } = await read(page);
      await set(page, { status: undefined });
      expect((await read(page)).field).toBe(field);
      await set(page, { fields: 5 });
      expect((await read(page)).content).toBe(0);
    });
  }, 20_000);

/** Scrolls the content, with the focus on a field by its place, on the last button, or on nothing. */
const scroll = async (page: Page, focus: number | "button" | "nothing", to: "start" | "end") => {
  await page.evaluate(
    ([focus, to]) => {
      const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
      const button = document.querySelector<HTMLElement>(".k2-dialog > [data-slot=foot] .k2-btn:last-child")!;
      const target = typeof focus === "number" ? body.querySelectorAll("input")[focus]! : button;
      target.focus({ preventScroll: true });
      if (focus === "nothing") target.blur();
      body.scrollTop = to === "end" ? body.scrollHeight : 0;
    },
    [focus, to] as const,
  );
  await settled(page);
};
for (const width of [1440, 390])
  test(`${width} px: with no field in use, a dialog stands after a change of its status as one that opens like that, and a sheet gets no higher`, async () => {
    await withPage(width, async (page) => {
      const look = async () => {
        const { height, content } = await read(page);
        return { height, content };
      };
      // content that fits without a status and scrolls with a long one, and a field that is scrolled out of sight
      for (const [focus, fields] of [
        ["nothing", width < 1024 ? 7 : 9],
        ["button", width < 1024 ? 7 : 9],
        [0, 16],
      ] as const)
        for (const words of [
          [undefined, long, undefined],
          [long, short, long],
        ]) {
          await open(page, { fields, status: words[0] });
          for (const status of words.slice(1)) {
            await scroll(page, focus, "end");
            const { height } = await look();
            await set(page, { status });
            const now = await look();
            // a longer status takes its room from the content of a sheet, so nothing on it moves up
            if (width < 1024 && status === long) {
              expect({ focus, words, height: now.height }).toEqual({ focus, words, height });
              continue;
            }
            await open(page, { fields, status });
            expect({ focus, status, ...now }).toEqual({ focus, status, ...(await look()) });
          }
        }
    });
  }, 40_000);

for (const width of [1440, 390])
  test(`${width} px: what a status that went leaves out of sight comes back as the person scrolls up`, async () => {
    await withPage(width, async (page) => {
      const fields = width < 1024 ? 7 : 9;
      await open(page, { fields });
      const fresh = await read(page);
      await scroll(page, fields - 1, "end");
      await set(page, { status: long });
      await scroll(page, fields - 1, "end");
      const { field } = await read(page);
      await set(page, { status: undefined });
      const now = await read(page);
      expect({ field: now.field, height: now.height }).toEqual({ field, height: fresh.height });
      await scroll(page, fields - 1, "start");
      expect(await read(page)).toMatchObject({ height: fresh.height, content: 0, covered: 0 });
    });
  }, 20_000);

/** The dialog, what of its content is out of sight, and the room between the content and the foot. */
const shape = async (page: Page) => {
  const { height, content } = await read(page);
  const room = await page.evaluate(() => {
    const end = document.querySelector(".k2-dialog-body")!.lastElementChild!.getBoundingClientRect().bottom;
    return Math.round(document.querySelector(".k2-dialog > [data-slot=foot] > .k2-bar")!.getBoundingClientRect().top - end);
  });
  return { height, content, room };
};
for (const [width, height] of [
  [390, 844],
  [390, 600],
  [390, 420],
  [1440, 900],
  [1440, 420],
] as const)
  test(`${width} × ${height} px: a status that made room for the field in use and went leaves nothing behind when the person leaves the field`, async () => {
    await withPage(
      width,
      async (page) => {
        for (const [fields, several] of [
          [1, undefined],
          [2, undefined],
          [1, 0],
          [9, undefined],
        ] as const)
          for (const letters of [272, 408]) {
            const name = { fields, several, letters };
            await open(page, { fields, several });
            const field = page.locator(".k2-dialog-body :is(input, textarea)").last();
            await field.click();
            await type(page, "!");
            await set(page, { status: `${long} ${long} ${long}`.slice(0, letters) });
            await set(page, { status: undefined });
            // the sheet itself is not higher any more, also while the person is still in the field
            const held = await read(page);
            await field.evaluate((element) => element.blur());
            await settled(page);
            const now = await shape(page);
            await open(page, { fields, several });
            await field.fill(await field.evaluate((element) => `${(element as HTMLInputElement).value}!`));
            await field.evaluate((element) => {
              element.blur();
              element.closest(".k2-dialog-body")!.scrollTop = 0;
            });
            await settled(page);
            const fresh = await shape(page);
            expect({ ...name, held: held.height, height: now.height, content: now.content }).toEqual({
              ...name,
              held: fresh.height,
              height: fresh.height,
              content: fresh.content,
            });
            if (!fresh.content) expect({ ...name, room: now.room }).toEqual({ ...name, room: fresh.room });
          }
      },
      height,
    );
  }, 60_000);

for (const width of [1440, 390])
  test(`${width} px: what held a field goes when the person leaves it for a button, and not before the button is let go`, async () => {
    await withPage(width, async (page) => {
      const fields = width < 1024 ? 7 : 9;
      const field = page.locator(".k2-dialog-body input").last();
      const save = page.locator(".k2-dialog > [data-slot=foot] .k2-btn").last();
      await open(page, { fields });
      await field.click();
      await settled(page);
      const { top, height } = await read(page);
      for (const status of [undefined, long]) {
        await open(page, { fields, status });
        await field.click();
        await type(page, "!");
        await set(page, { status: long });
        await set(page, { status: undefined });
        const before = (await save.boundingBox())!;
        await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(100);
        await settled(page);
        expect(await save.boundingBox()).toEqual(before);
        await page.mouse.up();
        await settled(page);
        const now = await read(page);
        expect({ status, height: now.height, content: now.content }).toEqual({ status, height, content: 0 });
        // a dialog that moved up for the field stands where it stood
        if (!status) expect(now.top).toBe(top);
      }
    });
  }, 20_000);

test("390 px: lines that a person removes while a status stands keep the field in sight and leave no room on the sheet when it goes", async () => {
  await withPage(390, async (page) => {
    for (const several of [0, 2])
      for (const left of ["Neu", "Wert\nZwei\nDrei\nVier\nFünf"]) {
        await open(page, { fields: 3, several });
        await page.locator(".k2-dialog-body textarea").click();
        await page.locator(".k2-dialog-body textarea").fill(left);
        await settled(page);
        const { height } = await read(page);
        await page.locator(".k2-dialog-body textarea").fill("Wert\nZwei\nDrei\nVier\nFünf\nSechs\nSieben\nAcht");
        await settled(page);
        await say(page, long, "eight lines");
        await page.locator(".k2-dialog-body textarea").fill(left);
        await settled(page);
        expect({ several, left, covered: (await read(page)).covered }).toEqual({ several, left, covered: 0 });
        await say(page, undefined, "fewer lines");
        expect({ several, left, height: (await read(page)).height }).toEqual({ several, left, height });
      }
  });
}, 40_000);

for (const [width, height] of [
  [1440, 420],
  [390, 420],
] as const)
  test(`${width} × ${height} px: in a field taller than the room, the line with the caret stays in sight when a status comes`, async () => {
    await withPage(
      width,
      async (page) => {
        for (const several of [1, 2])
          for (const up of [0, 3, 8]) {
            await open(page, { fields: 3, several });
            await page.locator(".k2-dialog-body textarea").click();
            await type(page, "\nZwei\nDrei\nVier\nFünf\nSechs\nSieben\nAcht\nNeun");
            for (let line = 0; line < up; line++) await page.keyboard.press("ArrowUp");
            await settled(page);
            await set(page, { status: `${long} ${long}` });
            const line = await page.evaluate((up) => {
              const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
              const shown = body.getBoundingClientRect().top;
              const end = document.activeElement!.getBoundingClientRect().bottom - up * 20;
              return { above: Math.max(0, shown - end + 20), under: Math.max(0, Math.round(end - shown - body.clientHeight)) };
            }, up);
            expect({ several, up, ...line }).toEqual({ several, up, above: 0, under: 0 });
          }
      },
      height,
    );
  }, 40_000);

test("1440 × 420 px: a status under a focused part without a caret that is taller than the room gives the dialog room", async () => {
  await withPage(
    1440,
    async (page) => {
      await open(page, { fields: 1 });
      await page.evaluate(() => {
        const list = document.createElement("div");
        list.tabIndex = 0;
        list.style.cssText = "flex: none; height: 600px";
        document.querySelector(".k2-dialog-body")!.append(list);
        list.focus({ preventScroll: true });
        window.getSelection()!.removeAllRanges();
      });
      await settled(page);
      const { height } = await read(page);
      await set(page, { status: `${long} ${long}` });
      const after = await page.evaluate(() => {
        const [body, foot] = [".k2-dialog-body", ".k2-dialog > [data-slot=foot]"].map((part) => document.querySelector(part)!);
        return Math.round(foot!.getBoundingClientRect().top - body!.getBoundingClientRect().bottom);
      });
      expect({ height: (await read(page)).height, overlap: Math.min(0, after) }).toEqual({ height, overlap: 0 });
    },
    420,
  );
}, 20_000);

test("390 px: a field that the person scrolled out of sight is not brought back by a status", async () => {
  await withPage(390, async (page) => {
    await open(page, { fields: 16 });
    await page.locator(".k2-dialog-body input").first().click();
    const body = page.locator(".k2-dialog-body");
    await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await settled(page);
    const { field } = await read(page);
    await set(page, { status: long });
    expect((await read(page)).field).toBe(field);
  });
}, 20_000);

/** A press held for 100 ms: only Chromium can hold a finger, WebKit taps. */
const press = async (page: Page, touch: boolean, x: number, y: number) => {
  if (!touch) return page.mouse.click(x, y, { delay: 100 });
  if (browser.browserType().name() !== "chromium") return page.touchscreen.tap(x, y);
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(100);
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
};
// a sheet stays a sheet until it closes, also when the window turns wide: the press must not give it a dialog's place
for (const touch of [false, true])
  test(`a button of the foot stays under the ${touch ? "finger" : "pointer"} when the window turned while the dialog was open`, async () => {
    for (const widths of [
      [768, 1024],
      [768, 1024, 768],
      [1024, 768],
      [1024, 768, 1024],
    ])
      await withPage(
        widths[0]!,
        async (page) => {
          await open(page, { fields: 2, error: true });
          await page.locator(".k2-dialog-body input").nth(1).focus();
          await set(page, { error: false });
          for (const width of widths.slice(1)) {
            await page.setViewportSize({ width, height: 1792 - width });
            await settled(page);
          }
          const save = page.locator(".k2-dialog > [data-slot=foot] .k2-btn").last();
          await save.evaluate((button) => button.addEventListener("click", () => button.setAttribute("data-pressed", "")));
          const before = (await save.boundingBox())!;
          await press(page, touch, before.x + before.width / 2, before.y + before.height / 2);
          await settled(page);
          const pressed = await save.evaluate((button) => button.hasAttribute("data-pressed"));
          expect({ widths, pressed, box: await save.boundingBox() }).toEqual({ widths, pressed: true, box: before });
        },
        1792 - widths[0]!,
        touch,
      );
  }, 40_000);
