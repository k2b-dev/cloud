import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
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
 * height starts at the title: the row of the note's symbol above it belongs to the note's page, not to the editor. The
 * line above a table is there only for who writes, so its height does not count either.
 */
const drawn = (page: Page) =>
  page.evaluate((words) => {
    const root = document.querySelector(".cm-content, #notebook-book-content")!;
    const round = (value: number) => Math.round(value * 10) / 10 + 0;
    const find = (words: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(words);
        if (at < 0) continue;
        const range = new Range();
        range.setStart(node, at);
        range.setEnd(node, at + words.length);
        return { box: range.getClientRects()[0]!, element: node.parentElement! };
      }
      return null;
    };
    const title = find(words[0]!)!.box.y;
    const lines = [...root.querySelectorAll(".k2b-ste-block")].map((block) => ({
      y: block.getBoundingClientRect().y,
      height: block.querySelector(".k2b-ste-table")!.getBoundingClientRect().y - block.getBoundingClientRect().y,
    }));
    const place = ({ x, y }: { x: number; y: number }) => {
      const above = lines.filter((line) => line.y < y).reduce((sum, line) => sum + line.height, 0);
      return { left: round(x), top: round(y - title - above) };
    };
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
          .filter((entry) => !task(entry))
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
    // CodeMirror draws only what stands near the screen, so the screen is high; and lower than the note, so both views
    // have their scroll bar.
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
      await settle(book);
      expect([await write.locator(".k2b-ste-line").count(), await book.locator(".k2b-ste-line").count()]).toEqual([1, 0]);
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
      // Every line of the quote has its mark, also the one without words, and no line stands beside it.
      const marks = await write.evaluate(() =>
        [...document.querySelectorAll(".cm-line")]
          .filter((line) => line.textContent!.startsWith(">"))
          .map((line) => getComputedStyle(document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()!.parentElement!).color),
      );
      expect(marks).toHaveLength(4);
      const quote = await book.evaluate(() => {
        const mark = (element: Element, place: string) => {
          const style = getComputedStyle(element, place);
          return style.content.startsWith('">') ? [style.color] : [];
        };
        return {
          marks: [...document.querySelectorAll("blockquote > p, blockquote .notebook-book-quote-line")].flatMap((line) => [
            ...mark(line, "::before"),
            ...mark(line, "::after"),
          ]),
          beside: getComputedStyle(document.querySelector("blockquote")!).borderLeftWidth,
        };
      });
      expect(quote).toEqual({ marks, beside: "0px" });
    } finally {
      await write.close();
      await book.close();
    }
  }, 30_000);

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

for (const width of [1440, 390]) {
  test(`at ${width} px nothing shows above and beside the line while it stands at the top of a long table`, async () => {
    const rows = Array.from({ length: 60 }, (_, index) => `| Guest ${index + 1} | ${index + 1} |`);
    serverState.given = ["# Guests", "", "Everybody who comes.", "", "| Name | Table |", "| --- | --- |", ...rows, "", "End"].join("\n");
    const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: width === 390, hasTouch: width === 390 });
    const errors = collectErrors(page);
    try {
      await page.goto(`${server.url}?given&page&head`);
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await page.locator('.k2b-ste-cell[data-r="2"][data-c="0"]').click();
      const line = page.locator(".k2b-ste-line[data-active]");
      await settled(page);
      // In its own place it covers nothing.
      expect(await line.getAttribute("data-away")).toBeNull();
      for (const [key, steps] of [
        ["ArrowDown", 40],
        ["ArrowUp", 25],
      ] as const) {
        for (let step = 0; step < steps; step++) await page.keyboard.press(key);
        await settled(page);
        const shown = await line.evaluate((line) => {
          const port = line.closest<HTMLElement>(".k2b-scroll-area")!.getBoundingClientRect();
          const grid = line.parentElement!.querySelector(".k2b-ste-table")!.getBoundingClientRect();
          const { bottom } = line.getBoundingClientRect();
          const found: string[] = [];
          for (let y = port.top + 1; y < bottom - 1; y += 2)
            for (const x of [grid.left + 1, grid.left + 24, (grid.left + grid.right) / 2, grid.right - 2]) {
              const there = document.elementFromPoint(x, y);
              if (!there?.closest(".k2b-ste-line")) found.push(`${Math.round(x)}, ${Math.round(y)}: ${there?.className}`);
            }
          return { found, away: line.hasAttribute("data-away") };
        });
        expect(shown).toEqual({ found: [], away: true });
      }
      expect(errors).toEqual([]);
    } finally {
      serverState.given = "";
      await page.close();
    }
  }, 60_000);
}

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
