import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { State } from "../../test/v2-dialog-height.client";

// Content that is loaded gives the dialog its height, whatever the status in the foot did before it or with it
// (test/v2-dialog-height.client.tsx): the dialog stands as high as one that opens like that. What the person does
// themselves (types, pastes, undoes, opens a part) is not loaded: under a status that changed, the dialog keeps its box.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
*, *::before, *::after { animation: none !important; transition: none !important; }`;
const font = readFileSync(resolve(import.meta.dir, "../../node_modules/@fontsource/onest/files/onest-latin-600-normal.woff2"));

const short = "Es fehlt: Begründung.";
const long =
  "Es fehlt noch die Begründung für diese Änderung. Ohne sie wird die Anfrage nicht gesendet, bitte ergänze sie. Die Leitung prüft sie danach zusammen mit der Buchhaltung und meldet sich bei Rückfragen.";
const lines = " Ein Satz, der über mehrere Zeilen läuft, ohne dass jemand Enter drückt, und dann noch einer dazu.".repeat(2);
const windows = [
  [1440, 900],
  [390, 844],
  [1440, 420],
  [390, 420],
] as const;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-height.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, height: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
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

const ready = async (page: Page) => {
  await page.waitForFunction(() => [...document.images].every((image) => image.complete));
  await settled(page);
};
const open = async (page: Page, state: State) => {
  await page.evaluate((next) => window.__k2ShowDialog(next), state);
  await page.getByRole("dialog").waitFor({ state: "visible" });
  await ready(page);
};
/** Changes the page in one update, as an answer of the server does: no key and no press of the person is part of it. */
const set = async (page: Page, change: Partial<State>) => {
  await page.evaluate((next) => window.__k2ChangeDialog(next), change);
  await ready(page);
};
const field = (page: Page, place: number) => page.locator(".k2-dialog-body :is(input, textarea)").nth(place);

/** Where the dialog, its content and the field in use stand, and how much of the two is out of sight. */
const read = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector(".k2-dialog")!.getBoundingClientRect();
    const body = document.querySelector<HTMLElement>(".k2-dialog-body")!;
    const shown = body.getBoundingClientRect();
    const field = document.activeElement!.getBoundingClientRect();
    return {
      top: Math.round(dialog.top),
      height: Math.round(dialog.height),
      content: Math.round(shown.height),
      whole: body.scrollHeight,
      hidden: body.scrollHeight - body.clientHeight,
      field: Math.round(field.top),
      covered: Math.max(0, Math.round(field.bottom - shown.top - body.clientHeight), Math.round(shown.top - field.top)),
    };
  });
type Place = Awaited<ReturnType<typeof read>>;
const size = ({ height, hidden }: Place) => ({ height, hidden });
const box = ({ top, height, content }: Place) => ({ top, height, content });

const loads: [name: string, start: State, load: Partial<State>][] = [
  ["fields", { fields: 1 }, { fields: 5 }],
  ["less than its loading rows", { fields: 5 }, { fields: 1 }],
  ["a picture", { fields: 1 }, { picture: true }],
  // lines of their own: for words that wrap, WebKit does not make this field higher
  ["words a script fills in", { fields: 2, several: 1 }, { filled: "Eins\nZwei\nDrei\nVier\nFünf\nSechs" }],
];
const said: [name: string, from: string | undefined, to: string | undefined][] = [
  ["comes", undefined, long],
  ["is short and comes", undefined, short],
  ["goes", long, undefined],
  ["gets longer", short, long],
];
for (const [width, height] of windows)
  for (const [content, start, load] of loads)
    test(`${width} × ${height} px: loaded content (${content}) makes the dialog as high as one that opens like that, with and after a status`, async () => {
      await withPage(width, height, async (page) => {
        await open(page, start);
        const { whole } = await read(page);
        await open(page, { ...start, ...load });
        expect(Math.abs((await read(page)).whole - whole)).toBeGreaterThan(2);
        for (const [status, from, to] of said) {
          await open(page, { ...start, ...load, status: to });
          const fresh = size(await read(page));
          const orders: [string, Partial<State>[]][] = [
            ["with it", [{ ...load, status: to }]],
            ["after it", [{ status: to }, load]],
          ];
          for (const [order, steps] of orders) {
            const name = `${order}, a status that ${status}`;
            await open(page, { ...start, status: from });
            for (const step of steps) await set(page, step);
            expect({ name, ...size(await read(page)) }).toEqual({ name, ...fresh });
          }
        }
      });
    }, 30_000);

// A load is over once the dialog has its height: a status that changes later holds the field in use, as in a dialog that
// opened with this content.
const later: [name: string, status: string | undefined][] = [
  ["a short status", short],
  ["no status", undefined],
  ["the long one again", long],
];
for (const [width, height, fields, used] of [
  [1440, 900, 9, 8],
  [390, 844, 5, 1],
] as const)
  test(`${width} × ${height} px: after a load the person works in field ${used + 1}, a status that changes holds it as in a dialog that opened like that`, async () => {
    await withPage(width, height, async (page) => {
      const places = async (loads: boolean) => {
        await open(page, { fields: loads ? 1 : fields, status: long });
        if (loads) await set(page, { fields });
        await field(page, used).click();
        await page.keyboard.type("!");
        await settled(page);
        const loaded = await read(page);
        await set(page, { status: short });
        const less = await read(page);
        await set(page, { status: long });
        const again = await read(page);
        // the long status again: nothing is hidden that was in sight before
        expect(size(again)).toEqual(size(loaded));
        return { loaded, less, again };
      };
      expect(await places(true)).toEqual(await places(false));
    });
  }, 20_000);

test("1440 × 900 px: after a load under a status, the next status does not move the field of a person who pressed before", async () => {
  await withPage(1440, 900, async (page) => {
    await open(page, { fields: 2 });
    await field(page, 1).click();
    await set(page, { status: long });
    await set(page, { fields: 9 });
    const before = await read(page);
    for (const [, status] of later) {
      await set(page, { status });
      expect((await read(page)).field).toBe(before.field);
    }
  });
}, 20_000);

// A height that changes where nothing came is no load: under a status that changed, the dialog keeps its box.
for (const [width, height] of windows)
  test(`${width} × ${height} px: a font that arrives and larger letters are not loaded, under a status the dialog keeps its box`, async () => {
    await withPage(width, height, async (page) => {
      await open(page, { fields: 2, letters: true });
      await set(page, { status: long });
      const before = await read(page);
      await page.addStyleTag({
        content: `@font-face { font-family: Late; size-adjust: 250%; src: url(data:font/woff2;base64,${font.toString("base64")}); }`,
      });
      await page.evaluate(() => document.fonts.load("16px Late"));
      await settled(page);
      const late = await read(page);
      expect(late.whole).toBeGreaterThan(before.whole);
      expect(box(late)).toEqual(box(before));
      await page.addStyleTag({ content: ".k2-dialog-body label { line-height: 40px !important; }" });
      await settled(page);
      const larger = await read(page);
      expect(larger.whole).toBeGreaterThan(late.whole);
      expect(box(larger)).toEqual(box(before));
    });
  }, 20_000);

for (const [width, height] of windows)
  test(`${width} × ${height} px: after a load, a status that changes finds the dialog as one that opened like that`, async () => {
    await withPage(width, height, async (page) => {
      const places = async (start: State, load?: Partial<State>) => {
        await open(page, start);
        if (load) await set(page, load);
        const seen = [{ name: "loaded", ...(await read(page)) }];
        for (const [name, status] of later) {
          await set(page, { status });
          seen.push({ name, ...(await read(page)) });
        }
        return seen;
      };
      const opened = await places({ fields: 5, status: long });
      expect(await places({ fields: 1, status: long }, { fields: 5 })).toEqual(opened);
      expect(await places({ fields: 1 }, { fields: 5, status: long })).toEqual(opened);
      // above 1024 px the dialog stands free, so the field in use does not move at all
      if (width > 1024) expect(new Set(opened.slice(0, 3).map(({ field }) => field)).size).toBe(1);
    });
  }, 20_000);

for (const height of [844, 420])
  test(`390 × ${height} px: a phone that is turned loads nothing, a status that changes then holds the sheet as before`, async () => {
    await withPage(390, height, async (page) => {
      const places = async (turned: boolean) => {
        await page.setViewportSize({ width: turned ? 390 : 700, height });
        await open(page, { fields: 5, note: true, status: long });
        await field(page, 1).click();
        await page.keyboard.type("!");
        await page.setViewportSize({ width: 700, height });
        await settled(page);
        await settled(page);
        const seen = [box(await read(page))];
        for (const status of [short, long]) {
          await set(page, { status });
          seen.push(box(await read(page)));
        }
        return seen;
      };
      expect(await places(true)).toEqual(await places(false));
    });
  }, 20_000);

for (const [width, height] of windows)
  test(`${width} × ${height} px: the field in use stays whole in sight when content is loaded, and one that was scrolled away stays away`, async () => {
    await withPage(width, height, async (page) => {
      for (const steps of [[{ fields: 9, status: long }], [{ status: long }, { fields: 9 }]]) {
        await open(page, { fields: 3 });
        await field(page, 2).click();
        await page.keyboard.type("!");
        for (const step of steps) await set(page, step);
        expect(await field(page, 2).evaluate((element) => element === document.activeElement)).toBe(true);
        expect((await read(page)).covered).toBe(0);
      }
      await open(page, { fields: 16 });
      await field(page, 0).click();
      await set(page, { status: long });
      await page.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, body.scrollHeight));
      await settled(page);
      const scrolled = () => page.locator(".k2-dialog-body").evaluate((body) => body.scrollTop);
      const before = await scrolled();
      await set(page, { note: true });
      expect(await scrolled()).toBeGreaterThanOrEqual(before - 1);
    });
  }, 40_000);

// What the person does under a status that changed: the dialog and the room of its content keep their place.
const deeds: Record<string, (page: Page) => Promise<unknown>> = {
  "types new lines": (page) => page.keyboard.type("\nZwei\nDrei\nVier"),
  "types words that wrap": (page) => page.keyboard.insertText(lines),
  "removes a line": (page) => page.keyboard.press("Backspace"),
  "pastes and undoes": async (page) => {
    // the text comes as a paste brings it, in one input: reading the clipboard needs a permission that WebKit has not
    await page.keyboard.insertText(lines);
    await settled(page);
    await page.keyboard.press("ControlOrMeta+z");
  },
  "opens a part": (page) => page.getByRole("button", { name: "Weitere Angaben" }).click(),
  "opens a list and chooses": async (page) => {
    await page.locator(".k2-dialog-body [data-k2-part=Select]").click();
    await page.getByRole("option", { name: "Ort 3" }).hover();
    await settled(page);
    await page.getByRole("option", { name: "Ort 3" }).click();
  },
};
for (const [width, height] of windows)
  test(`${width} × ${height} px: what the person changes themselves is not loaded, under a status the dialog keeps its box`, async () => {
    await withPage(width, height, async (page) => {
      for (const [name, does] of Object.entries(deeds)) {
        await open(page, { fields: 3, several: 0, filled: "Wert\nZwei\nDrei\nVier\n", group: false, popups: true });
        await field(page, 0).click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.type("!");
        await page.keyboard.press("Backspace");
        await settled(page);
        await set(page, { status: long });
        const before = await read(page);
        await does(page);
        await settled(page);
        expect({ name, ...box(await read(page)) }).toEqual({ name, ...box(before) });
      }
    });
  }, 40_000);

test("390 px: an error under a field that comes with a status is not loaded content, the sheet keeps its box", async () => {
  await withPage(390, 844, async (page) => {
    await open(page, { fields: 3 });
    await field(page, 1).click();
    await settled(page);
    const before = await read(page);
    await set(page, { error: true, status: long });
    const { top, height } = await read(page);
    expect({ top, height }).toEqual({ top: before.top, height: before.height });
  });
}, 20_000);
