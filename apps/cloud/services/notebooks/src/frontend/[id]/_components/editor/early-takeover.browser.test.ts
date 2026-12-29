import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { NOTE_PREVIEW_ID } from "./note-preview";
import {
  collectErrors,
  differences,
  numbersOnScreen,
  openEarly,
  rowsOnScreen,
  serverState,
  settle,
  signs,
  startNoteServer,
} from "./note-preview.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

for (const height of [600, 2160])
  test(`the early view drawn anew shows every row of the screen, and the later ones once the reader scrolls: ${height}px`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height } });
    try {
      const { preview, release } = await openEarly(page, "print&anew=alone");
      const old = await preview.elementHandle();
      release();
      await page.waitForFunction((old) => !old?.isConnected, old);
      await settle(page);
      // A row that is not laid out has no text on the screen.
      const seen = () =>
        page.evaluate(() => {
          const port = document.querySelector("#notebook-note-preview .k2b-scroll-area")!.getBoundingClientRect();
          const rows = [...document.querySelectorAll("#notebook-note-preview [data-line]")].filter((row) => row.textContent!.trim());
          const inside = rows.filter(
            (row) => row.getBoundingClientRect().bottom > port.top && row.getBoundingClientRect().top < port.bottom,
          );
          return { waiting: rows.filter((row) => !row.checkVisibility()).length, inside: inside.map((row) => row.checkVisibility()) };
        });
      const first = await seen();
      expect(first.inside.length).toBeGreaterThan(5);
      expect(first.inside).not.toContain(false);
      expect(first.waiting > 0).toBe(height === 600);
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = port.scrollHeight;
      });
      await settle(page);
      const scrolled = await seen();
      expect(scrolled.waiting).toBe(0);
      expect(scrolled.inside.length).toBeGreaterThan(5);
      expect(scrolled.inside).not.toContain(false);
    } finally {
      await page.close();
    }
  }, 30_000);

for (const [width, height, mode, theme] of [
  [1440, 900, "write", "light"],
  [1440, 900, "write", "dark"],
  [1440, 900, "readonly", "light"],
  [390, 844, "write", "light"],
  [390, 844, "readonly", "light"],
] as const)
  test(`the editor takes over a note of every kind and nothing moves: ${width}px, ${mode}, ${theme}`, async () => {
    const query = `kinds&head${mode === "readonly" ? "&readonly" : ""}${theme === "dark" ? "&dark" : ""}`;
    const open = () => browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    const measured = await open();
    let last = 0;
    let insideTable = 0;
    try {
      await openEarly(measured, query);
      // settled: openEarly has waited for the fonts and the first frames, and the page's code that could move the view is still held.
      [last, insideTable] = await measured.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port): [number, number] => {
        const table = port.querySelector("table")!.getBoundingClientRect();
        return [port.scrollHeight - port.clientHeight, Math.round(table.top + table.height / 2 - port.getBoundingClientRect().top)];
      });
    } finally {
      await measured.close();
    }
    const found: string[] = [];
    // One screen after the other: the note is opened anew for each, scrolled there before the editor comes.
    const tops = [insideTable, last];
    for (let top = 0; top < last; top += height - 160) tops.push(top);
    for (const top of tops) {
      const page = await open();
      const errors = collectErrors(page);
      const asked: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/block-preview")) asked.push(request.url());
      });
      try {
        const { takeOver } = await openEarly(page, query);
        await page.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port, top) => {
          port.scrollTop = top;
        }, top);
        await settle(page);
        const before = await rowsOnScreen(page);
        await takeOver();
        if (mode === "write") await page.locator('.cm-content[contenteditable="true"]').waitFor();
        await settle(page);
        const after = await rowsOnScreen(page);
        expect(before.length).toBeGreaterThan(3);
        found.push(...differences(before, after).map((what) => `at ${top}: ${what}`));
        expect(asked).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
    expect(found).toEqual([]);
  }, 120_000);

// The page of a note as Cloud shows it: the sidebar and the details take their room, and the comments stand beside the text.
// In a small window the details cover the note.
const widths = {
  1900: ["", "&details"],
  1440: ["", "&details"],
  1280: ["", "&details"],
  1100: ["", "&details"],
  1000: [""],
  390: [""],
};
for (const width of [1900, 1440, 1280, 1100, 1000, 390] as const)
  test(`the editor takes over on the page of a note and nothing moves, with and without details: ${width}px`, async () => {
    const found: string[] = [];
    for (const [mode, look] of [
      ["write", "rich"],
      ["readonly", "rich"],
      ["write", "source"],
      ["readonly", "source"],
    ] as const)
      for (const details of widths[width]) {
        const name = `${mode}, ${look}${details.replaceAll("&", ", ")}`;
        // As high as the note, so one opening shows every row.
        const page = await browser.newPage({ viewport: { width, height: 3600 }, isMobile: width === 390, hasTouch: width === 390 });
        try {
          const { takeOver } = await openEarly(page, `kinds&page&mode=${look}${mode === "readonly" ? "&readonly" : ""}${details}`);
          const [before, numbers] = [await rowsOnScreen(page), await numbersOnScreen(page)];
          expect(before.length).toBeGreaterThan(40);
          expect(numbers.length > 40).toBe(look === "source");
          await takeOver();
          if (mode === "write") await page.locator('.cm-content[contenteditable="true"]').waitFor();
          await settle(page);
          found.push(...differences(before, await rowsOnScreen(page)).map((what) => `${name}: ${what}`));
          const after = await numbersOnScreen(page);
          if (after.length !== numbers.length) found.push(`${name}: ${numbers.length} numbers before, ${after.length} after`);
          for (const [index, there] of after.entries()) {
            const here = numbers[index];
            if (here && (here.number !== there.number || Math.abs(here.left - there.left) > 1 || Math.abs(here.top - there.top) > 1))
              found.push(`${name}: number ${JSON.stringify(here)} before, ${JSON.stringify(there)} after`);
          }
        } finally {
          await page.close();
        }
      }
    expect(found.slice(0, 20)).toEqual([]);
  }, 180_000);

// The details stand behind the note in the HTML, so the browser often lays the note out before they arrive.
for (const [width, mode] of [
  [1440, "write"],
  [1440, "readonly"],
  [1100, "write"],
  [1100, "readonly"],
] as const)
  test(`the early view keeps its lines when the details arrive after it: ${width}px, ${mode}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 3600 } });
    try {
      await openEarly(page, `kinds&page&mode=rich&details&late${mode === "readonly" ? "&readonly" : ""}`);
      const details = page.locator("#main .k2-pane[data-detail]");
      expect(await details.count()).toBe(0);
      const alone = await rowsOnScreen(page);
      serverState.sendRest();
      await details.waitFor();
      await settle(page);
      const arrived = await rowsOnScreen(page);
      expect(differences(alone, arrived)).toEqual([]);
      // The same rows laid out with the details beside them from the start.
      for (const display of ["none", ""]) {
        await page.locator(".notebook-note-preview__scroller").evaluate((scroller, display) => {
          if (scroller instanceof HTMLElement) scroller.style.display = display;
        }, display);
        await settle(page);
      }
      expect(differences(arrived, await rowsOnScreen(page))).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("the early view shows a sign for every character that the editor shows one for", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 3600 } });
  try {
    const { takeOver } = await openEarly(page, "signs&page");
    const drawnSigns = () =>
      page.locator(".cm-specialChar").evaluateAll((all) => all.map((sign) => `${sign.outerHTML} ${getComputedStyle(sign).color}`));
    // settled: openEarly has waited for the fonts and the first frames, and the page's code that could move the view is still held.
    const [before, drawn] = [await rowsOnScreen(page), await drawnSigns()];
    expect(before.at(-1)!.glyphs.join()).toContain("Am Ende.");
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    // The editor marks each of its own as not editable.
    expect(drawn).toEqual((await drawnSigns()).map((sign) => sign.replace(' contenteditable="false"', "")));
    expect(drawn.length).toBe(signs.length + 4);
    expect(differences(before, await rowsOnScreen(page))).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

/** The rows on the screen in every painted frame from now on, each different picture once: where a row stands and its text. */
const recordFrames = (page: Page) =>
  page.evaluateHandle(() => {
    const frames: string[] = [];
    const paint = new MessageChannel();
    // The message comes after the frame is painted, so it sees what the person saw.
    paint.port1.onmessage = () => {
      const early = document.querySelector("#notebook-note-preview .notebook-note-preview__rows");
      const root = early ?? document.querySelector(".cm-content");
      const port = root?.closest(".k2b-scroll-area")?.getBoundingClientRect();
      const later = ".notebook-note-preview__later";
      const all = [...(root?.children ?? [])].flatMap((row) => (row.matches(later) ? [...row.children] : [row]));
      const rows = all.flatMap((row) => {
        const box = row.getBoundingClientRect();
        if (!port || box.height === 0 || box.bottom <= port.top || box.top >= port.bottom || row.matches(".cm-gap")) return [];
        const grid = row.querySelector("table")?.getBoundingClientRect();
        const places = [box.top, box.left, box.width, box.height, grid?.left ?? 0, grid?.width ?? 0].map(Math.round);
        return [`${places.join(" ")} ${row.textContent!.replace(/\s+/g, " ").trim().slice(0, 40)}`];
      });
      const seen = rows.join("\n");
      if (seen !== frames.at(-1)) frames.push(seen);
    };
    const next = () => {
      paint.port2.postMessage(null);
      requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
    return frames;
  });

for (const [note, width, height, mode] of [
  ["kinds", 1440, 900, "write"],
  ["kinds", 390, 844, "readonly"],
  // With `parity` the page has the styles of the real one, where no bar takes room from the text.
  ["long&parity", 1440, 900, "write"],
] as const)
  test(`every frame of the takeover shows the same rows, also on a slow device: ${note}, ${width}px, ${mode}`, async () => {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });
    try {
      const { takeOver } = await openEarly(page, `${note}${mode === "readonly" ? "&readonly" : ""}`);
      // A phone's processor needs long enough for a note that the editor would show frames of an unfinished one.
      if (browser.browserType().name() === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      }
      const recorded = await recordFrames(page);
      await settle(page);
      await takeOver();
      if (mode === "write") await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      const frames = await recorded.jsonValue();
      const first = frames[0]!.split("\n");
      expect(first.length).toBeGreaterThan(3);
      const moved = frames.flatMap((frame, index) => {
        const rows = frame.split("\n");
        if (rows.length !== first.length)
          return [`frame ${index}: ${rows.length} rows instead of ${first.length}, the last one "${rows.at(-1)}"`];
        return rows.flatMap((row, at) => {
          const [seen, wanted] = [row.split(" "), first[at]!.split(" ")];
          const far = seen.slice(0, 6).some((place, side) => Math.abs(Number(place) - Number(wanted[side])) > 1);
          return far || seen.slice(6).join(" ") !== wanted.slice(6).join(" ") ? [`frame ${index}: "${row}" instead of "${first[at]}"`] : [];
        });
      });
      expect(moved).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a selection made in the early view stays when the editor takes over", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const { takeOver } = await openEarly(page, "markdown");
    await page
      .locator(".notebook-note-preview__line")
      .nth(6)
      .dblclick({ position: { x: 60, y: 10 } });
    const words = await page.evaluate(() => document.getSelection()!.toString().trim());
    expect(words.length).toBeGreaterThan(2);
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    expect(await page.evaluate(() => document.getSelection()!.toString().trim())).toBe(words);
  } finally {
    await page.close();
  }
}, 30_000);

test("words selected in a drawn block of the early view leave the block drawn and the caret out of it, as in the editor", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    const { preview, takeOver } = await openEarly(page, "kinds&page");
    await preview.locator(".cm-katex-block .katex-html").first().dblclick();
    expect(await page.evaluate(() => document.getSelection()!.isCollapsed)).toBe(false);
    await takeOver();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settle(page);
    const state = () =>
      page.evaluate(() => ({
        drawn: document.querySelectorAll(".cm-content .cm-katex-block").length,
        open: document.querySelectorAll(".cm-block-source-toggle").length,
      }));
    const after = await state();
    expect(after.open).toBe(0);
    expect(after.drawn).toBeGreaterThan(0);
    await page
      .locator(".cm-content .cm-katex-block")
      .first()
      .click({ position: { x: 6, y: 6 } });
    await settle(page);
    expect(await state()).toEqual(after);
    // The next letter shows where the caret stands: still at the start of the note.
    await page.keyboard.press("z");
    await settle(page);
    expect(await page.locator(".cm-content .cm-line").first().textContent()).toStartWith("z");
    expect(await state()).toEqual(after);
  } finally {
    await page.close();
  }
}, 30_000);

test("where a reader scrolled and what they selected stays when the note can be written in", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  try {
    await page.route("**/notes/note01/document**", async (route) => {
      await held;
      await route.continue();
    });
    const { takeOver } = await openEarly(page, "press&page");
    await takeOver();
    await settle(page);
    const port = page.locator(".notebook-editor-frame .k2b-scroll-area");
    await port.evaluate((port) => {
      port.scrollTop = 1400;
    });
    await settle(page);
    const line = page.locator(".cm-line").filter({ hasText: "vor dem Ende" });
    await line.nth(Math.floor((await line.count()) / 2)).dblclick({ position: { x: 20, y: 10 } });
    const now = async () => ({
      words: await page.evaluate(() => document.getSelection()!.toString().trim()),
      scrolled: await port.evaluate((port) => Math.round(port.scrollTop)),
    });
    const before = await now();
    expect(before.words).toBe("Absatz");
    expect(before.scrolled).toBeGreaterThan(1000);
    open();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await page.waitForTimeout(500);
    await settle(page);
    expect(await now()).toEqual(before);
  } finally {
    open();
    await page.close();
  }
}, 30_000);
