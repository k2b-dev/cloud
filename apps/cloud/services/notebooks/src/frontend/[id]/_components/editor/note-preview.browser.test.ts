import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { buildNotePdfHtml } from "../../../../service/note-pdf";
import { headState, noteHeadHtml } from "../head/note-head";
import { noteHeadOf } from "../head/note-head.fixture";
import { atRest, READ_NOTE, readRowPlaces, watchReadRow } from "../head/read-row.fixture";
import { EARLY_VIEW_BUDGET } from "./early-text";
import { NOTE_PREVIEW_ID } from "./note-preview";
import {
  collectErrors,
  headingMarkdown,
  markdown,
  parityWords,
  placesMarkdown,
  serverState,
  settle,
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

const measure = (page: Page, selector: string, count: number) =>
  page.evaluate(
    ({ selector, count }) =>
      Array.from(document.querySelectorAll(selector))
        .slice(0, count)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let glyph: { top: number; left: number; width: number; height: number } | null = null;
          for (let node = walker.nextNode(); node && !glyph; node = walker.nextNode()) {
            const offset = node.textContent?.search(/\S/) ?? -1;
            if (offset < 0) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const box = range.getBoundingClientRect();
            glyph = { top: box.top, left: box.left, width: box.width, height: box.height };
          }
          return {
            box: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
            glyph,
            color: getComputedStyle(element).color,
          };
        }),
    { selector, count },
  );
/** What stands under the title: the whole of it, each part of the line and each row of the contents. */
const HEAD_PARTS = ".nb-head, .nb-part, .nb-contents, .nb-contents li";
const closeTo = (actual: number, expected: number, context: string) => expect(Math.abs(actual - expected), context).toBeLessThanOrEqual(1);
/** The note in the Cloud shell, between an entry for another note and one for a heading of this note. */
const openBetweenEntries = async (page: Page) => {
  const current = `${server.url.origin}/app/notebooks/book01/notes/note01`;
  const hrefs = { before: `${server.url.origin}/app/notebooks/book01/notes/note02`, current, next: `${current}#heading-next` };
  await page.goto(current);
  const editable = page.locator('.cm-content[contenteditable="true"]');
  await editable.waitFor();
  const length = await page.evaluate(({ before, current, next }) => {
    history.replaceState({ note: "before" }, "", before);
    history.pushState({ note: "current" }, "", current);
    history.pushState({ note: "next" }, "", next);
    return history.length;
  }, hrefs);
  await page.evaluate(() => history.back());
  await page.waitForURL(current);
  const entry = () => page.evaluate(() => ({ note: history.state?.note, length: history.length }));
  return { hrefs, editable, entry, length };
};
const typeDraft = async (page: Page, editable: Locator) => {
  await editable.focus();
  await page.keyboard.press("Control+End");
  // The test server never confirms an edit, so leaving waits for it and then asks.
  await page.keyboard.type("keep this draft");
};

test("a declined Back keeps the editor, the draft and both neighbouring entries", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const errors = collectErrors(page);
  try {
    const { hrefs, editable, entry, length } = await openBetweenEntries(page);
    await typeDraft(page, editable);
    // A second Back while the first one is still held asks nothing more.
    await page.evaluate(() => history.back());
    await page.waitForTimeout(300);
    await page.evaluate(() => history.back());
    const dialog = page.getByRole("dialog");
    await dialog.waitFor({ timeout: 15_000 });
    expect(await dialog.count()).toBe(1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForURL(hrefs.current);
    expect(await entry()).toEqual({ note: "current", length });
    expect(await editable.textContent()).toContain("keep this draft");
    // A heading of the same note keeps the editor, so neither direction asks.
    await page.evaluate(() => history.forward());
    await page.waitForURL(hrefs.next);
    expect(await entry()).toEqual({ note: "next", length });
    await page.evaluate(() => history.back());
    await page.waitForURL(hrefs.current);
    expect(await entry()).toEqual({ note: "current", length });
    expect(await dialog.count()).toBe(0);
    expect(await editable.textContent()).toContain("keep this draft");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a confirmed Back opens the other note and leaves the way forward", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const errors = collectErrors(page);
  try {
    const { hrefs, editable, entry, length } = await openBetweenEntries(page);
    await typeDraft(page, editable);
    await page.evaluate(() => history.back());
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Leave", exact: true }).click({ timeout: 15_000 });
    await dialog.waitFor({ state: "hidden" });
    await editable.filter({ hasText: "Agenda" }).waitFor();
    expect(page.url()).toBe(hrefs.before);
    expect(await entry()).toEqual({ note: "before", length });
    await page.evaluate(() => history.forward());
    await editable.filter({ hasText: "Wochenplan" }).waitFor();
    expect(page.url()).toBe(hrefs.current);
    expect(await entry()).toEqual({ note: "current", length });
    expect(await dialog.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a Back that cannot load its note keeps the open one, and its retry leaves the way forward", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    const { hrefs, editable, entry, length } = await openBetweenEntries(page);
    serverState.routeStateDown = true;
    await page.evaluate(() => history.back());
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.waitFor();
    expect(page.url()).toBe(hrefs.current);
    expect(await editable.textContent()).toContain("Wochenplan");
    serverState.routeStateDown = false;
    await retry.click();
    await editable.filter({ hasText: "Agenda" }).waitFor();
    expect(page.url()).toBe(hrefs.before);
    expect(await entry()).toEqual({ note: "before", length });
    await page.evaluate(() => history.forward());
    await editable.filter({ hasText: "Wochenplan" }).waitFor();
    expect(await entry()).toEqual({ note: "current", length });
  } finally {
    serverState.routeStateDown = false;
    await page.close();
  }
}, 60_000);

for (const width of [390, 1280]) {
  test(`the slash menu accepts a choice on the last line of a short note (${width}px)`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = collectErrors(page);
    try {
      await page.goto(server.url.href + "?short");
      const editable = page.locator('.cm-content[contenteditable="true"]');
      await editable.waitFor();
      const documents: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest()) documents.push(request.url());
      });
      if (width > 600) {
        await page.getByRole("link", { name: "Agenda", exact: true }).click();
        await editable.filter({ hasText: "Agenda" }).waitFor({ timeout: 5000 });
      }
      await editable.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("/");
      const menu = page.locator(".cm-tooltip-autocomplete");
      await menu.waitFor({ timeout: 3500 });
      const selected = menu.locator('[aria-selected="true"]');
      const first = await selected.textContent();
      await page.keyboard.press("ArrowDown");
      expect(await selected.textContent()).not.toBe(first);
      await page.keyboard.type("h2");
      await selected.filter({ hasText: /Heading 2/i }).waitFor({ timeout: 3500 });
      await selected.click({ timeout: 3500 });
      await page.keyboard.type("Friday");
      await editable.locator(".cm-line").filter({ hasText: "Friday" }).waitFor({ timeout: 3000 });
      expect(await editable.textContent()).not.toContain("/h2");
      expect(documents).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}

for (const fixture of [
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false },
  { mode: "rich", width: 390, height: 844, readOnly: false, dark: false, historyIncomplete: false, headings: false },
  { mode: "source", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false },
  { mode: "rich", width: 1280, height: 800, readOnly: true, dark: false, historyIncomplete: false, headings: false },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: true, historyIncomplete: true, headings: false },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: true },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: false, head: true },
  { mode: "rich", width: 390, height: 844, readOnly: false, dark: false, historyIncomplete: false, headings: false, head: true },
  { mode: "rich", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: true, head: true },
  { mode: "rich", width: 390, height: 844, readOnly: false, dark: false, historyIncomplete: false, headings: true, head: true },
  { mode: "source", width: 1280, height: 800, readOnly: false, dark: false, historyIncomplete: false, headings: true, head: true },
  { mode: "rich", width: 1280, height: 800, readOnly: true, dark: false, historyIncomplete: false, headings: true, head: true },
] as const) {
  test(`preview hands off without moving lines or glyphs: ${fixture.mode}, ${fixture.width}px, ${fixture.readOnly ? "read-only" : "write"}, ${fixture.dark ? "dark" : "light"}${fixture.headings ? ", heading code" : ""}${"head" in fixture ? ", line and contents under the title" : ""}`, async () => {
    const page = await browser.newPage({
      viewport: { width: fixture.width, height: fixture.height },
      isMobile: fixture.width === 390,
      hasTouch: fixture.width === 390,
    });
    const errors = collectErrors(page);
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/editor.js", async (route) => {
      await blocked;
      await route.continue();
    });
    try {
      await page.goto(
        `${server.url}?mode=${fixture.mode}${fixture.readOnly ? "&readonly" : ""}${fixture.dark ? "&dark" : ""}${fixture.historyIncomplete ? "&historyIncomplete" : ""}${fixture.headings ? "&headings" : ""}${"head" in fixture ? "&head" : ""}`,
        { waitUntil: "commit" },
      );
      const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
      await preview.waitFor({ state: "visible" });
      const rows = preview.locator(".notebook-note-preview__line");
      expect(await rows.nth(0).isVisible()).toBe(true);
      expect(await rows.nth(2).isVisible()).toBe(true);
      // Rich mode shows no mark before the title: the editor reveals none until the person acts in it.
      expect(await rows.nth(0).textContent()).toBe(fixture.mode === "source" ? "# Wochenplan" : "Wochenplan");
      expect(await rows.nth(2).textContent()).toContain("Wir sammeln");
      const count = (fixture.headings ? headingMarkdown : markdown).split("\n").length;
      expect(await rows.count()).toBe(count);
      expect(await rows.nth(count - 1).textContent()).toContain("a list item");
      await settle(page);
      const before = await measure(page, ".notebook-note-preview__line", count);
      const metaBefore = await measure(page, HEAD_PARTS, 40);
      if ("head" in fixture) {
        if (fixture.mode === "rich") closeTo(before[0]!.box.height, fixture.width === 390 ? 32 : 40, "Title: height");
        expect(metaBefore.length).toBeGreaterThan(1);
      }
      release?.();
      await page.waitForSelector(".cm-content");
      await preview.waitFor({ state: "detached" });
      if (!fixture.readOnly) await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      const after = await measure(page, ".cm-line", count);
      const metaAfter = await measure(page, HEAD_PARTS, 40);
      expect(metaAfter).toHaveLength(metaBefore.length);
      metaBefore.forEach(({ box }, index) => {
        for (const property of ["top", "left", "width", "height"] as const)
          closeTo(metaAfter[index]!.box[property], box[property], `Under the title, ${index}: ${property}`);
      });
      expect(errors).toEqual([]);
      expect(after).toHaveLength(before.length);
      before.forEach((line, index) => {
        const mounted = after[index]!;
        for (const property of ["top", "left", "width", "height"] as const) {
          closeTo(mounted.box[property], line.box[property], `Line ${index + 1}: ${property}`);
          if (line.glyph) {
            expect(mounted.glyph).not.toBeNull();
            closeTo(mounted.glyph![property], line.glyph[property], `Glyph ${index + 1}: ${property}`);
          } else expect(mounted.glyph).toBeNull();
        }
        expect(mounted.color).toBe(line.color);
      });
      expect(await page.locator(".cm-content").textContent()).toContain("a list item");
      expect(await page.locator(".cm-content").getAttribute("contenteditable")).toBe(fixture.readOnly ? "false" : "true");
      if (!fixture.readOnly) {
        await page.locator(".cm-content").focus();
        await page.keyboard.type("Hello");
        expect(await page.locator(".cm-content").textContent()).toContain("Hello");
      }
    } finally {
      release?.();
      await page.close();
    }
  }, 30_000);
}

/**
 * Where and how each of the words, every tag, every sign of a list and every table row of the parity note is drawn. The
 * height starts at the title: the row of the note's symbol above it belongs to the note's page, not to the editor.
 */
const drawn = (page: Page) =>
  page.evaluate((words) => {
    const root = document.querySelector(".cm-content, #notebook-book-content")!;
    const round = (value: number) => Math.round(value * 10) / 10 + 0;
    const find = (words: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(words);
        // The contents under the title name the headings, too.
        if (at < 0 || node.parentElement!.closest(".nb-head")) continue;
        const range = new Range();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        return { box: range.getClientRects()[0]!, element: node.parentElement! };
      }
      return null;
    };
    const title = find(words[0]!)!.box.y;
    const place = (box: { x: number; y: number }) => ({ left: round(box.x), top: round(box.y - title) });
    const px = (value: string) => `${round(Number.parseFloat(value))}px`;
    const type = (style: CSSStyleDeclaration) => [style.color, px(style.fontSize), style.fontWeight].join(" ");
    /** The line a mark draws through or under the words; what stands in a box of its own takes none from around it. */
    const line = (element: Element, kind: string) => {
      for (let at: Element | null = element; at && at !== root; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.textDecorationLine.includes(kind)) return style.textDecorationColor;
        if (style.display === "inline-block") break;
      }
      return "none";
    };
    // The editor draws the signs of a list as elements, Book before the entry.
    const editor = root.matches(".cm-content");
    const before = (entry: Element) => {
      const style = getComputedStyle(entry, "::before");
      const box = entry.getBoundingClientRect();
      return { style, box: { x: box.x + Number.parseFloat(style.left), y: box.y + Number.parseFloat(style.top) } };
    };
    const sign = (element: Element) => ({ style: getComputedStyle(element), box: element.getBoundingClientRect() });
    const all = (selector: string) => [...root.querySelectorAll(selector)];
    const task = (entry: Element) => entry.querySelector(":scope > input, :scope > p:first-child > input") !== null;
    const dots = editor
      ? all(".custom-list-dot").map(sign)
      : all("ul > li")
          .filter((entry) => !task(entry) && !entry.closest(".nb-head"))
          .map(before);
    const numbers = editor ? all(".custom-list-marker-ordered").map(sign) : all("ol > li").map(before);
    const named = <T>(name: string, items: T[], see: (item: T) => { left: number; top: number; look: string }) =>
      Object.fromEntries(items.map((item, index) => [`${name} ${index + 1}`, see(item)]));
    return {
      ...Object.fromEntries(
        words.map((words) => {
          const found = find(words);
          return [words, found && { ...place(found.box), look: type(getComputedStyle(found.element)) }];
        }),
      ),
      ...named("tag", all(".nb-inline-tag:has(.cm-tag-pill), .notebook-book-tag"), (tag) => {
        const box = tag.getBoundingClientRect();
        const pill = getComputedStyle(tag.querySelector("a") ?? tag);
        return { ...place(box), look: [px(`${box.width}`), px(`${box.height}`), pill.backgroundColor, type(pill)].join(" ") };
      }),
      ...named("dot", dots, ({ style, box }) => ({
        ...place(box),
        look: [px(style.width), px(style.height), style.borderRadius, style.borderTopWidth, style.backgroundColor, style.color].join(" "),
      })),
      ...named("number", numbers, ({ style, box }) => ({
        ...place(box),
        look: [px(style.width), px(style.height), style.paddingRight, style.fontVariantNumeric, type(style)].join(" "),
      })),
      ...named("task", all('input[type="checkbox"]').map(sign), ({ style, box }) => ({
        ...place(box),
        look: [
          px(style.width),
          px(style.height),
          style.borderTopWidth,
          style.borderTopColor,
          style.borderRadius,
          style.backgroundColor,
        ].join(" "),
      })),
      ...named("table row", [...root.querySelector("table")!.rows], (row) => {
        const box = row.getBoundingClientRect();
        const cell = getComputedStyle(row.cells[0]!);
        return {
          ...place(box),
          look: [Math.round(box.width), Math.round(box.height), cell.borderBottomWidth, cell.borderBottomColor].join(" "),
        };
      }),
      "link's line": { left: 0, top: 0, look: line(find("Beispielseite")!.element, "underline") },
      "finished task's line": { left: 0, top: 0, look: line(find("Fertige Aufgabe")!.element, "line-through") },
      "open task's line": { left: 0, top: 0, look: line(find("Offen darin")!.element, "line-through") },
    } as Record<string, { left: number; top: number; look: string } | null>;
  }, parityWords);

// the desktop in both themes, a window with the narrow grid beside the navigation, and the phone
for (const [width, theme] of [
  [1440, "light"],
  [1440, "dark"],
  [900, "light"],
  [390, "light"],
] as const)
  test(`${width}, ${theme}: every line, sign and table row stands and looks in Book as in Edit`, async () => {
    const pages = await Promise.all(
      ["", "&book"].map(async (view) => {
        const page = await browser.newPage({ viewport: { width, height: 1600 }, isMobile: width === 390, hasTouch: width === 390 });
        await page.goto(`${server.url}?parity&head${view}${theme === "dark" ? "&dark" : ""}`);
        return page;
      }),
    );
    const [write, book] = pages as [Page, Page];
    try {
      await write.locator('.cm-content[contenteditable="true"]').waitFor();
      await write.locator(".k2b-ste-table").waitFor();
      await settle(write);
      // CodeMirror draws only what stands near the screen, so the screen is high; and lower than the note, so both views
      // have their scroll bar.
      const height = Math.round((await write.locator(".cm-content").boundingBox())!.height) - 50;
      for (const page of pages) {
        await page.setViewportSize({ width, height });
        await settle(page);
        await settled(page);
      }
      const [edit, read] = [await drawn(write), await drawn(book)];
      expect(Object.keys(read)).toEqual(Object.keys(edit));
      expect(
        Object.entries(edit).flatMap(([name, there]) => {
          const here = read[name];
          if (!there || !here) return [`${name}: ${there ? "not in Book" : "not in Edit"}`];
          return [
            ...(Math.abs(here.left - there.left) > 1 ? [`${name}: left ${there.left} in Edit, ${here.left} in Book`] : []),
            ...(Math.abs(here.top - there.top) > 1 ? [`${name}: top ${there.top} in Edit, ${here.top} in Book`] : []),
            ...(here.look === there.look ? [] : [`${name}: ${there.look} in Edit, ${here.look} in Book`]),
          ];
        }),
      ).toEqual([]);
      expect(edit["finished task's line"]!.look).toBe("none");
      // Each quote has its line, from its first row to its last one, and no sign.
      const lines = (page: Page) =>
        page.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>(".cm-line.nb-quote-line")];
          const first = document.querySelector(".nb-title-line, #notebook-book-content h1")!.getBoundingClientRect().top;
          const color = (value: string) => /rgba?\([^)]*\)/.exec(value)![0];
          const found: [left: number, top: number, bottom: number, width: number, color: string][] = [];
          for (const quote of document.querySelectorAll("#notebook-book-content blockquote")) {
            const box = quote.getBoundingClientRect();
            const style = getComputedStyle(quote);
            found.push([box.left, box.top, box.bottom, Number.parseFloat(style.borderLeftWidth), color(style.borderLeftColor)]);
          }
          // Rows right below each other continue a line that stands at the same place.
          for (const row of rows) {
            const box = row.getBoundingClientRect();
            const style = getComputedStyle(row);
            const start = Number.parseFloat(style.backgroundPositionX);
            for (let quote = 0; quote < Number(style.getPropertyValue("--nb-quotes")); quote++) {
              const left = box.left + start + quote * 19;
              const open = found.find((line) => Math.abs(line[0] - left) < 1 && Math.abs(line[2] - box.top) < 1);
              if (open) open[2] = box.bottom;
              else found.push([left, box.top, box.bottom, 3, color(style.backgroundImage)]);
            }
          }
          return found
            .map(([left, top, bottom, width, color]) => [left, top - first, bottom - first, width, color] as const)
            .sort((one, other) => one[1] - other[1] || one[0] - other[0]);
        });
      const [drawnLines, bookLines] = [await lines(write), await lines(book)];
      expect(drawnLines).toHaveLength(3);
      expect(bookLines.map(([, , , width, color]) => [width, color])).toEqual(drawnLines.map(([, , , width, color]) => [width, color]));
      for (const [index, line] of drawnLines.entries())
        for (const side of [0, 1, 2] as const)
          expect(Math.abs(line[side] - bookLines[index]![side]), `line ${index + 1}, side ${side}`).toBeLessThanOrEqual(1);
      expect(
        await write.evaluate(() => [...document.querySelectorAll(".cm-line")].filter((line) => line.textContent!.startsWith(">")).length),
      ).toBe(0);
    } finally {
      await write.close();
      await book.close();
    }
  }, 30_000);

/** The room between two tasks, where their boxes and words begin, and the room below each heading, in 16ths of a `rem`. */
const rooms = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector)!;
    const unit = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const row = (words: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(words);
        if (at < 0 || node.parentElement!.closest(".nb-head")) continue;
        const range = new Range();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        const box = range.getBoundingClientRect();
        const middle = (box.top + box.bottom) / 2;
        const line = Number.parseFloat(getComputedStyle(node.parentElement!).lineHeight);
        return { left: box.left, top: middle - line / 2, bottom: middle + line / 2 };
      }
      throw new Error(`${words} is not drawn in ${selector}`);
    };
    const edge = row("Ein Satz").left;
    const tasks = ["Erste Aufgabe", "Zweite Aufgabe", "Dritte Aufgabe"].map(row);
    const between = (one: { bottom: number }, other: { top: number }) => (other.top - one.bottom) / unit;
    return {
      "between the first two tasks": between(tasks[0]!, tasks[1]!),
      "between the last two tasks": between(tasks[1]!, tasks[2]!),
      "where the words of a task begin": (tasks[0]!.left - edge) / unit,
      "where its box begins": (root.querySelector('input[type="checkbox"]')!.getBoundingClientRect().left - edge) / unit,
      "below the small heading": between(row("Kleine Überschrift"), row("Unter der kleinen")),
      "below the middle heading": between(row("Mittlere Überschrift"), row("Unter der mittleren")),
      "below the large heading": between(row("Große Überschrift"), row("Unter der großen")),
    };
  }, selector);

for (const width of [1440, 390])
  test(`${width}: every place that draws a note has the same room in its tasks and below its headings as Edit`, async () => {
    const found: Record<string, Awaited<ReturnType<typeof rooms>>> = {};
    const see = async (name: string, selector: string, address: string | null, prepare: (page: Page) => Promise<unknown>) => {
      const page = await browser.newPage({ viewport: { width, height: 1600 } });
      try {
        if (address !== null) await page.goto(`${server.url}?places&head${address}`);
        await prepare(page);
        await settled(page);
        found[name] = await rooms(page, selector);
      } finally {
        await page.close();
      }
    };
    const edit = async (page: Page) => {
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
    };
    const print = async (page: Page) => {
      await edit(page);
      await page.emulateMedia({ media: "print" });
      await page.waitForSelector(".notebook-note-print[data-print-region]", { state: "attached" });
    };
    await see("Edit", ".cm-content", "", edit);
    await see("the first view", "#notebook-note-preview", "", async (page) => {
      await page.route("**/editor.js", (route) => route.abort());
      await page.reload();
      await settle(page);
    });
    // A public page is Book, too.
    await see("Book", "#notebook-book-content", "&book", settle);
    await see("a saved version", ".notebook-book-content", "&version", settle);
    await see("the print copy", ".notebook-note-print", "", print);
    // As NotePdfDialog.tsx hands a note with maps to the printer.
    await see("the print copy with maps", ".notebook-map-print-document", "", async (page) => {
      await print(page);
      await page.evaluate(() => {
        const article = document.createElement("article");
        article.className = "notebook-map-print-document notebook-book-content";
        article.setAttribute("data-print-region", "");
        article.innerHTML = document.querySelector(".notebook-note-print")!.innerHTML;
        document.body.append(article);
        document.documentElement.classList.add("notebook-map-printing");
      });
    });
    for (const templateId of ["document", "report", "compact"] as const)
      await see(`the PDF, ${templateId}`, "body", null, async (page) => {
        await page.emulateMedia({ media: "print" });
        const { html } = buildNotePdfHtml({
          markdown: placesMarkdown,
          notebookShortId: "ABC123",
          publicOrigin: "https://cloud.example.test",
          locale: "en",
          templateId,
        });
        await page.setContent(html);
      });
    const { Edit: wanted, ...places } = found;
    expect(Math.abs(wanted!["where the words of a task begin"] - 28)).toBeLessThanOrEqual(0.5);
    expect(
      Object.entries(places).flatMap(([place, values]) =>
        Object.entries(values).flatMap(([what, value]) => {
          const there = wanted![what as keyof typeof values];
          return Math.abs(value - there) > 1 ? [`${place}, ${what}: ${value.toFixed(1)}, in Edit ${there.toFixed(1)}`] : [];
        }),
      ),
    ).toEqual([]);
  }, 60_000);

/** The ways a note can begin, each with the words to look for. */
const beginnings = {
  "a sentence": ["Erst ein Satz.\n\n# Danach\n\nMehr davon.\n", ["Erst ein Satz.", "Danach", "Mehr davon."]],
  "a sentence, then headings": [
    "Erst ein Satz.\n\n# Danach\n\nMehr davon.\n\n## Weiter\n\nNoch mehr.\n\n## Schluss\n\nDas Ende.\n",
    ["Erst ein Satz.", "Danach", "Mehr davon.", "Weiter", "Noch mehr."],
  ],
  "a smaller heading": ["## Klein\n\nMehr davon.\n", ["Klein", "Mehr davon."]],
  "only a title": ["# Allein", ["Allein"]],
  "a title and text right below": ["# Titel\nMehr davon.\n", ["Titel", "Mehr davon."]],
  "an indented title": ["  # Titel\n\nMehr davon.\n", ["Titel", "Mehr davon."]],
  "a title with === below": ["Titel\n===\n\nMehr davon.\n", ["Titel", "Mehr davon."]],
  nothing: ["", []],
} satisfies Record<string, [note: string, words: string[]]>;

/**
 * What stands under the title and each of the words, from the first of them down. The row of "===" is Markdown that only
 * Edit shows, so what stands below it moves up by its height.
 */
const beginning = (page: Page, words: string[]) =>
  page.evaluate((words) => {
    const root = document.querySelector(".cm-content, #notebook-book-content")!;
    const found: Record<string, { left: number; top: number; look: string }> = {};
    const head = root.querySelector(".nb-head");
    if (head) {
      const box = head.getBoundingClientRect();
      found["the line below the title"] = { left: box.x, top: box.y, look: `${Math.round(box.width)}` };
    }
    for (const text of words) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (node) =>
        node.textContent!.includes(text) && !node.parentElement!.closest(".nb-head") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
      );
      const node = walker.nextNode();
      if (!node) continue;
      const range = new Range();
      const at = node.textContent!.indexOf(text);
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      const box = range.getClientRects()[0]!;
      const style = getComputedStyle(node.parentElement!);
      const look = [Math.round(Number.parseFloat(style.fontSize) * 10) / 10, style.fontWeight, style.color, Math.round(box.width)];
      found[text] = { left: box.x, top: box.y, look: look.join(" ") };
    }
    const first = Math.min(...Object.values(found).map(({ top }) => top));
    const underline = [...root.querySelectorAll(".cm-line")].find((line) => line.textContent === "===")?.getBoundingClientRect();
    const above = (top: number) => first + (underline && top > underline.top ? underline.height : 0);
    return Object.fromEntries(Object.entries(found).map(([name, place]) => [name, { ...place, top: place.top - above(place.top) }]));
  }, words);

for (const width of [1440, 390])
  for (const [name, [note, words]] of Object.entries(beginnings))
    test(`${width}: a note that begins with ${name} looks in Book as in Edit`, async () => {
      serverState.given = note;
      const open = async (view: string) => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width === 390, hasTouch: width === 390 });
        await page.goto(`${server.url}?given&parity&head${view}`);
        return page;
      };
      const write = await open("");
      const book = await open("&book");
      try {
        await write.locator('.cm-content[contenteditable="true"]').waitFor();
        await settle(write);
        await settle(book);
        const [edit, read] = [await beginning(write, words), await beginning(book, words)];
        // an empty note has nothing under a title yet
        expect(Object.keys(edit)).toEqual(note ? ["the line below the title", ...words] : []);
        expect(Object.keys(read)).toEqual(Object.keys(edit));
        for (const [part, there] of Object.entries(edit)) {
          closeTo(read[part]!.left, there.left, `${part}: left`);
          closeTo(read[part]!.top, there.top, `${part}: top`);
          expect([part, read[part]!.look]).toEqual([part, there.look]);
        }
      } finally {
        await write.close();
        await book.close();
      }
    }, 30_000);

for (const width of [1440, 390])
  test(`${width}: the row being read stays while the early view gets a longer list of headings, and the one below the title grows downwards`, async () => {
    serverState.given = READ_NOTE;
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width === 390, hasTouch: width === 390 });
    const scrollBy = (top: number) =>
      page.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port, top) => port.scrollBy(0, top), top);
    const show = async (headings: string[]) => {
      const text = `# Plan\n\n${headings.map((heading) => `## ${heading}`).join("\n\n")}`;
      const head = noteHeadHtml(headState(noteHeadOf(text)), {
        now: "2026-11-20T12:00:00.000Z",
        timeZone: "UTC",
        locale: "en",
        notebookId: "book01",
      });
      await page.evaluate((head) => window.dispatchEvent(new CustomEvent("new-head", { detail: head })), head);
      await settle(page);
      return page.locator(`#${NOTE_PREVIEW_ID} .nb-contents li`).count();
    };
    try {
      await page.goto(`${server.url}?given&head&mode=rich&anew=alone`);
      await page.locator(`#${NOTE_PREVIEW_ID} .nb-contents`).waitFor({ state: "attached" });
      await settle(page);
      await watchReadRow(page, `#${NOTE_PREVIEW_ID} [data-line]`);
      await settle(page);
      await scrollBy((await readRowPlaces(page)).at(-1)! - 450);
      await atRest(page);
      const place = (await readRowPlaces(page)).at(-1)!;
      expect(place).toBeWithin(0, 900);
      expect(await show(["One", "Two", "Three", "Four", "Five"])).toBe(5);
      expect(await show(["One", "Two"])).toBe(0);
      expect((await readRowPlaces(page)).filter((top) => !(Math.abs(top - place) <= 1))).toEqual([]);

      // the line under the title is in view: it stays where it is
      await scrollBy(-10_000);
      await atRest(page);
      expect(await show(["One", "Two", "Three"])).toBe(3);
      expect(await page.locator(`#${NOTE_PREVIEW_ID} .k2b-scroll-area`).evaluate((port) => port.scrollTop)).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a note longer than the preview keeps the editor's gutter and lines: source, 1280px", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = collectErrors(page);
  let release: (() => void) | undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/editor.js", async (route) => {
    await blocked;
    await route.continue();
  });
  try {
    await page.goto(`${server.url}?many&mode=source`, { waitUntil: "commit" });
    const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
    await preview.waitFor({ state: "visible" });
    expect(await preview.locator(".notebook-note-preview__line").count()).toBe(EARLY_VIEW_BUDGET.lines);
    await settle(page);
    const before = await measure(page, ".notebook-note-preview__line", 20);
    release?.();
    await page.waitForSelector(".cm-content");
    await preview.waitFor({ state: "detached" });
    await settle(page);
    const after = await measure(page, ".cm-line", 20);
    expect(errors).toEqual([]);
    expect(after).toHaveLength(before.length);
    before.forEach((line, index) => {
      for (const property of ["top", "left", "width", "height"] as const) {
        closeTo(after[index]!.box[property], line.box[property], `Line ${index + 1}: ${property}`);
        closeTo(after[index]!.glyph![property], line.glyph![property], `Glyph ${index + 1}: ${property}`);
      }
    });
  } finally {
    release?.();
    await page.close();
  }
}, 30_000);

/** The first line row at the scroll port's top edge, with its text and where it starts relative to that edge. */
const topLine = (page: Page, line: string) =>
  page.evaluate((line) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>(line));
    const port = rows[0]?.closest(".k2b-scroll-area");
    if (!port) throw new Error(`No scroll port around ${line}`);
    const edge = port.getBoundingClientRect().top;
    const row = rows.find((row) => row.getBoundingClientRect().bottom > edge);
    if (!row) throw new Error(`No ${line} at the top edge`);
    return { text: row.textContent, offset: row.getBoundingClientRect().top - edge, scrolled: port.scrollTop };
  }, line);

for (const fixture of [
  { mode: "rich", width: 1280, height: 800, readOnly: false, anew: false },
  { mode: "rich", width: 1280, height: 800, readOnly: false, anew: true },
  { mode: "rich", width: 390, height: 844, readOnly: false, anew: true },
  { mode: "rich", width: 390, height: 844, readOnly: true, anew: false },
  { mode: "source", width: 1280, height: 800, readOnly: false, anew: false },
] as const) {
  test(`the editor opens where the reader scrolled the preview: ${fixture.mode}, ${fixture.width}px, ${fixture.readOnly ? "read-only" : "write"}${fixture.anew ? ", drawn anew before" : ""}`, async () => {
    const page = await browser.newPage({
      viewport: { width: fixture.width, height: fixture.height },
      isMobile: fixture.width === 390,
      hasTouch: fixture.width === 390,
    });
    const errors = collectErrors(page);
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/editor.js", async (route) => {
      await blocked;
      await route.continue();
    });
    try {
      await page.goto(`${server.url}?long&mode=${fixture.mode}${fixture.readOnly ? "&readonly" : ""}${fixture.anew ? "&anew" : ""}`, {
        waitUntil: "commit",
      });
      const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
      await preview.waitFor({ state: "visible" });
      await settle(page);
      // Halfway into a wrapped line, so the restore has to keep an offset and not only a line.
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = 1210;
      });
      await settle(page);
      const before = await topLine(page, ".notebook-note-preview__line");
      expect(before.scrolled).toBeGreaterThan(1000);
      expect(before.text).not.toStartWith("Zeile 1:");
      // The line at the top edge in every frame, so not even one frame shows the note's start.
      const frames: string[] = [];
      await page.exposeFunction("recordTopLine", (text: string) => frames.push(text));
      await page.evaluate(() => {
        const record: unknown = Reflect.get(window, "recordTopLine");
        const frame = () => {
          const rows = Array.from(document.querySelectorAll<HTMLElement>(".notebook-note-preview__line, .cm-line"));
          const edge = rows[0]?.closest(".k2b-scroll-area")?.getBoundingClientRect().top ?? 0;
          if (typeof record === "function") record(rows.find((row) => row.getBoundingClientRect().bottom > edge)?.textContent ?? "");
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      release?.();
      await page.waitForSelector(".cm-content");
      await preview.waitFor({ state: "detached" });
      if (!fixture.readOnly) await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      const after = await topLine(page, ".cm-line");
      expect(errors).toEqual([]);
      expect(frames.length).toBeGreaterThan(0);
      expect(new Set(frames)).toEqual(new Set([before.text]));
      expect(after.text).toBe(before.text);
      closeTo(after.offset, before.offset, "Offset of the line at the top edge");
      if (!fixture.readOnly) {
        expect(await page.evaluate(() => document.activeElement?.classList.contains("cm-content"))).toBe(true);
      }
    } finally {
      release?.();
      await page.close();
    }
  }, 30_000);
}

for (const [note, width] of [
  ["chart", 375],
  ["chart", 1280],
  ["bars5", 375],
  ["bars15", 375],
  ["bars30", 375],
] as const) {
  test(`a chart that the server could not draw in time keeps its box while it loads and once it is drawn: ${note}, ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, isMobile: width < 600, hasTouch: width < 600 });
    const errors = collectErrors(page);
    let releaseEditor: (() => void) | undefined;
    let releasePreview: (() => void) | undefined;
    const editorHeld = new Promise<void>((resolve) => {
      releaseEditor = resolve;
    });
    const previewHeld = new Promise<void>((resolve) => {
      releasePreview = resolve;
    });
    await page.route("**/editor.js", async (route) => {
      await editorHeld;
      await route.continue();
    });
    await page.route("**/block-preview", async (route) => {
      await previewHeld;
      await route.continue();
    });
    const box = (selector: string) =>
      page.locator(selector).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
      });
    const same = (actual: Awaited<ReturnType<typeof box>>, expected: Awaited<ReturnType<typeof box>>, context: string) => {
      for (const property of ["top", "left", "width", "height"] as const)
        closeTo(actual[property], expected[property], `${context}: ${property}`);
    };
    try {
      await page.goto(`${server.url}?${note}&mode=rich&late`, { waitUntil: "commit" });
      const preview = page.locator(`#${NOTE_PREVIEW_ID}`);
      await preview.waitFor({ state: "visible" });
      await settle(page);
      const reserved = await box(`#${NOTE_PREVIEW_ID} .cm-query-block-widget`);
      const reservedFrame = await box(`#${NOTE_PREVIEW_ID} .notebook-book-chart`);
      // Title, subtitle and an 18rem frame: never a one-line placeholder. Thirty bar rows need far more.
      expect(reservedFrame.height).toBeGreaterThan(note === "bars30" ? 640 : 320);
      releaseEditor?.();
      await page.waitForSelector(".cm-content .cm-query-block-widget .notebook-book-chart");
      await preview.waitFor({ state: "detached" });
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settle(page);
      same(await box(".cm-content .cm-query-block-widget"), reserved, "Loading widget");
      same(await box(".cm-content .notebook-book-chart"), reservedFrame, "Loading frame");
      releasePreview?.();
      await page.waitForSelector(".cm-content .notebook-book-chart svg");
      await settle(page);
      same(await box(".cm-content .cm-query-block-widget"), reserved, "Drawn widget");
      same(await box(".cm-content .notebook-book-chart"), reservedFrame, "Drawn frame");
      if (note === "chart") expect(await page.locator(".cm-content .k2b-chart-legend li").allTextContents()).toEqual(["Umsatz", "Kosten"]);
      else expect(await page.locator(".cm-content .notebook-book-chart svg [data-chart-datum]").count()).toBe(Number(note.slice(4)));
      expect(errors).toEqual([]);
    } finally {
      releaseEditor?.();
      releasePreview?.();
      await page.close();
    }
  }, 30_000);
}

// The editor draws only what is near the viewport, so the page prints the note's Book copy instead (#1281).
for (const readOnly of [false, true])
  test(`prints the whole note from its Book copy, with text typed just before: ${readOnly ? "read-only" : "write"}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = collectErrors(page);
    try {
      await page.goto(`${server.url}?print${readOnly ? "&readonly" : ""}`);
      await page.waitForSelector(".cm-content");
      const copy = page.locator(".notebook-note-print");
      await copy.waitFor({ state: "attached" });
      expect(await copy.boundingBox()).toBeNull();
      if (!readOnly) {
        await page.locator('.cm-content[contenteditable="true"]').waitFor();
        await page.locator(".cm-content").focus();
        await page.keyboard.press("Control+End");
        await page.keyboard.type(" Zuletzt getippt.");
      }
      await page.emulateMedia({ media: "print" });
      await page.waitForSelector(".notebook-note-print[data-print-region]", { state: "attached" });
      for (const selector of ["#navigation", ".cm-editor"]) expect(await page.locator(selector).boundingBox(), selector).toBeNull();
      const paragraphs = copy.locator("p");
      expect(await paragraphs.count()).toBe(150);
      for (const paragraph of await paragraphs.all()) expect(await paragraph.boundingBox()).not.toBeNull();
      expect((await paragraphs.last().boundingBox())!.y).toBeGreaterThan(800);
      expect(await copy.locator("h1").textContent()).toBe("Feldnotizen");
      if (!readOnly) expect(await paragraphs.last().textContent()).toContain("Zuletzt getippt.");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
