/**
 * A block that a person marked, and a source that they opened, stay so while somebody else changes that very block
 * (#6944). What shows a frame is marked and nothing else is, for keys, letters, the clipboard and a tap alike, and no key
 * reaches what is folded away.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { DRAWN_BLOCKS, drawingsOf } from "./every-kind.fixture";
import { openNote } from "./long-note.browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const KINDS = Object.entries(DRAWN_BLOCKS);

const editor = (page: Page) => {
  const text = () => page.evaluate(() => window.noteHarness.editorText());
  const settle = () => page.evaluate(() => window.noteHarness.settle());
  const paste = (text: string) =>
    page.evaluate((text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, text);
  return {
    text,
    settle,
    paste,
    caret: (text: string, offset = 0, length = 0) =>
      page.evaluate(([text, offset, length]) => window.noteHarness.placeCaret(text, offset, length), [text, offset, length] as const),
    theirs: (from: number, to: number, insert = "") =>
      page.evaluate(([from, to, insert]) => window.noteHarness.edit(from, to, insert, "peer"), [from, to, insert] as const),
    marked: () => page.locator(".cm-drawn-block--marked").count(),
    drawn: () => page.locator(".cm-drawn-block").count(),
    sources: () => page.locator(".cm-block-source-toggle").count(),
    blocks: () => page.evaluate(() => window.noteHarness.blocks()),
    /** Takes back what this person did until the note is `before`. */
    back: async (before: string) => {
      for (let step = 0; step < 8 && (await text()) !== before; step++) await page.evaluate(() => window.noteHarness.undo());
      await settle();
      expect(await text()).toBe(before);
    },
  };
};

test.each(KINDS)(
  "a marked %s block that somebody else changes loses nothing to the next letter, Enter or paste",
  async (_kind, source) => {
    const note = `# Title\n\nAbove\n${source}\nBelow`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 }, { drawings: drawingsOf(note) });
    const errors = pageErrors(page);
    const { text, settle, paste, caret, theirs, marked, drawn, sources, blocks, back } = editor(page);
    const from = note.indexOf(source);
    const to = from + source.length;
    const write = {
      letters: () => page.keyboard.type("hello"),
      paste: () => paste("hello"),
      Enter: () => page.keyboard.press("Enter"),
    };
    const edits: [name: string, at: number, gone: string, insert: string][] = [
      ["the last character", to - 1, source.at(-1)!, ""],
      ["the first character", from, source[0]!, ""],
      ["a space behind", to, "", " "],
      ["a name above", from, "", "@name\n"],
      ["a word in front", from, "", "Hi "],
    ];
    try {
      for (const [name, at, gone, insert] of edits)
        for (const [way, act] of Object.entries(write)) {
          const place = `${name}, then ${way}`;
          const added = way === "Enter" ? "\n" : "\nhello";
          await caret("Above", 5);
          await page.keyboard.press("ArrowDown");
          expect(await marked(), place).toBe(1);
          // The block stays marked through the moment in which it is changed.
          await theirs(at, at + gone.length, insert);
          await settle();
          expect(await sources(), place).toBe(0);
          expect(await marked(), place).toBe(await drawn());
          const during = await text();
          const { caret: end, marked: framed } = await blocks();
          await act();
          await settle();
          // Enter behind a space at the end of a line takes the space along.
          expect((await text()).replace(/ $/gm, ""), place).toBe(
            `${during.slice(0, end)}${framed === null && way !== "Enter" ? "hello" : added}${during.slice(end)}`.replace(/ $/gm, ""),
          );
          await back(during);
          await caret("Above", 5);
          await theirs(at, at + insert.length, gone);
          await settle();
          expect(await text(), place).toBe(note);
          expect(await drawn(), place).toBe(1);
          // And when the other person puts it right before the next key.
          await page.keyboard.press("ArrowDown");
          await theirs(at, at + gone.length, insert);
          await settle();
          await theirs(at, at + insert.length, gone);
          await settle();
          expect(await marked(), place).toBe(1);
          expect((await blocks()).selected, place).toBe(source);
          await act();
          await settle();
          expect(await text(), place).toBe(`${note.slice(0, to)}${added}${note.slice(to)}`);
          expect(await drawn(), place).toBe(1);
          await back(note);
        }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  90_000,
);

test.each(KINDS)(
  "a %s source that a person opened stays open while somebody else writes its last line again",
  async (_kind, source) => {
    const note = `# Title\n\nAbove\n${source}\nBelow`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 }, { drawings: drawingsOf(note) });
    const { text, settle, caret, theirs, drawn, sources, blocks } = editor(page);
    const from = note.indexOf(source);
    const last = from + source.length - 1;
    try {
      await page.locator(".cm-drawn-block__toggle button").click();
      await caret(source, 2);
      for (const at of [last, from]) {
        await theirs(at, at + 1);
        await settle();
        expect((await blocks()).caret).toBe(at === from ? from + 1 : from + 2);
        await theirs(at, at, note[at]);
        await settle();
        expect(await text()).toBe(note);
        expect([await sources(), await drawn()]).toEqual([1, 0]);
        expect((await blocks()).caret).toBe(from + 2);
      }
      // It was opened with the button, so it also stays when the caret leaves it.
      await caret("Below");
      await settle();
      expect([await sources(), await drawn()]).toEqual([1, 0]);
      await page.locator(".cm-block-source-toggle button").click();
      expect([await sources(), await drawn()]).toEqual([0, 1]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each(KINDS)(
  "cut and copy take a marked %s block whole, however it came to its frame",
  async (_kind, source) => {
    const note = `# Title\n\nFirst\nAbove\n${source}\nBelow`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 }, { drawings: drawingsOf(note) });
    const { text, settle, caret, marked, paste, drawn, back } = editor(page);
    const clipboard = () => page.evaluate(() => Reflect.get(window, "clip") as string | undefined);
    try {
      await page.evaluate(() => {
        for (const name of ["copy", "cut"] as const)
          window.addEventListener(name, (event) => Reflect.set(window, "clip", event.clipboardData!.getData("text/plain")));
      });
      const ways: [name: string, before: string, reach: () => Promise<void>][] = [
        ["by a key", note, () => page.keyboard.press("ArrowDown")],
        // The caret is left at the first character of the block.
        [
          "by deleting the line above",
          note.replace("Above\n", ""),
          async () => {
            await caret("Above\n", 0, 6);
            await page.keyboard.press("Delete");
          },
        ],
      ];
      for (const [name, before, reach] of ways) {
        await caret("Above", 5);
        await reach();
        await settle();
        expect(await text(), name).toBe(before);
        expect(await marked(), name).toBe(1);
        await page.keyboard.press("ControlOrMeta+c");
        expect(await clipboard(), name).toBe(source);
        expect(await text(), name).toBe(before);
        await page.keyboard.press("ControlOrMeta+x");
        await settle();
        expect(await clipboard(), name).toBe(source);
        expect(await text(), name).toBe(before.replace(source, ""));
        await paste(source);
        await settle();
        expect(await text(), name).toBe(before);
        await caret("Below");
        expect(await drawn(), name).toBe(1);
        await back(note);
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each(KINDS)(
  "letters take the place of a selection with a %s block in it",
  async (_kind, source) => {
    const note = `# Title\n\nAbove\n${source}\nBelow`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 }, { drawings: drawingsOf(note) });
    const { text, settle, caret, sources, blocks, back } = editor(page);
    try {
      for (const [key, selected] of [
        ["Shift+ArrowDown", `${source}\n`],
        ["Shift+ArrowRight", `${source}\n`],
        ["Shift+ArrowUp", `\n${source}`],
        ["Shift+ArrowLeft", `\n${source}`],
      ] as const) {
        await caret("Above", 5);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press(key);
        expect([key, (await blocks()).selected, await sources()]).toEqual([key, selected, 0]);
        await page.keyboard.type("hello you");
        await settle();
        expect(await text(), key).toBe(note.replace(selected, "hello you"));
        await back(note);
      }
      await caret(`e\n${source}\nB`, 0, source.length + 4);
      await page.keyboard.type("hello you");
      await settle();
      expect(await text()).toBe("# Title\n\nAbovhello youelow");
    } finally {
      await page.close();
    }
  },
  60_000,
);

test.each(KINDS)(
  "a person writes above a %s block that the note begins with",
  async (_kind, source) => {
    const note = `${source}\nBelow`;
    const page = await openNote(browser, server.url, note, "Below", { width: 1440, height: 1000 }, { drawings: drawingsOf(note) });
    const { text, settle, caret, marked, drawn, back } = editor(page);
    const place = async () => {
      await settled(page);
      return page.locator(".cm-drawn-block").boundingBox();
    };
    const caretAbove = async () => {
      await settled(page);
      return page.locator(".cm-drawn-block").evaluate((element) => {
        const { content, borderTopWidth, width } = getComputedStyle(element, "::after");
        return content !== "none" && Number.parseFloat(borderTopWidth) >= 1 && Number.parseFloat(width) >= 1;
      });
    };
    try {
      const before = await place();
      await caret("Below");
      await page.keyboard.press("ArrowUp");
      expect([await marked(), await caretAbove()]).toEqual([1, false]);
      await page.keyboard.press("ArrowUp");
      expect([await marked(), await caretAbove()]).toEqual([0, true]);
      // Nothing is written yet, nothing moves, and the block cannot get lost there.
      for (const key of ["ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "Backspace", "ControlOrMeta+x", "Home"]) {
        await page.keyboard.press(key);
        await settle();
        expect([key, await text(), await marked(), await caretAbove()]).toEqual([key, note, 0, true]);
      }
      expect(await place()).toEqual(before);
      await page.keyboard.press("Enter");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.type("Intro");
      await settle();
      expect(await text()).toBe(`Intro\n${note}`);
      expect(await drawn()).toBe(1);
      await back(note);
      await caret("Below");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.type("Two words");
      await settle();
      expect(await text()).toBe(`Two words\n${note}`);
      expect(await drawn()).toBe(1);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("no key that moves reaches a block in a folded section, and a deletion shows it first", async () => {
  const { formula } = DRAWN_BLOCKS;
  for (const inside of [`Inside.\n\n${formula}`, formula]) {
    const note = `# Title\n\nAbove\n\n## Folded\n${inside}\n## Next\n\nThe end.`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 });
    const { text, settle, caret, marked, drawn, blocks } = editor(page);
    const next = note.indexOf("## Next");
    const heading = note.indexOf("## Folded") + "## Folded".length;
    try {
      await page.locator(".cm-line", { hasText: "Folded" }).locator(".note-section-arrow").click({ force: true });
      await settle();
      expect(await drawn()).toBe(0);
      await caret("## Next");
      await page.keyboard.press("ArrowUp");
      expect((await blocks()).caret).toBeLessThanOrEqual(heading);
      await page.keyboard.press("ArrowDown");
      expect((await blocks()).caret).toBeGreaterThanOrEqual(next);
      await caret("## Next");
      await page.keyboard.press("Shift+ArrowUp");
      // The fold is one thing in a selection: all of it or nothing.
      expect((await blocks()).selected).toContain(formula);
      expect([await marked(), await drawn(), await text()]).toEqual([0, 0, note]);
      // Joining the lines would leave no block. The section opens, and the block shows its frame first.
      await caret("## Next");
      await page.keyboard.press("Backspace");
      await settle();
      expect([await marked(), await drawn(), await text()]).toEqual([1, 1, note]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test.each(KINDS)(
  "a tap on a %s block marks it and does not open the keyboard of a phone",
  async (_kind, source) => {
    const note = `# Title\n\nAbove\n\n${source}\n\nBelow`;
    const page = await openNote(
      browser,
      server.url,
      note,
      "Title",
      { width: 390, height: 800 },
      {
        drawings: drawingsOf(note),
        device: { hasTouch: true, isMobile: true },
      },
    );
    const { caret, marked, text } = editor(page);
    const block = page.locator(".cm-drawn-block");
    const tap = async () => {
      await settled(page);
      const box = (await block.boundingBox())!;
      // Above its content, where no link, no button and nothing that scrolls stands.
      await page.touchscreen.tap(box.x + 12, box.y + 4);
      await settled(page);
    };
    const focused = () => page.evaluate(() => document.querySelector(".cm-content")!.contains(document.activeElement));
    const frame = () =>
      block.evaluate((element) =>
        [undefined, "::before"].map((part) => getComputedStyle(element, part).boxShadow + getComputedStyle(element, part).outline).join(),
      );
    try {
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        Reflect.set(window, "focused", 0);
        const { focus } = HTMLElement.prototype;
        HTMLElement.prototype.focus = function (options) {
          Reflect.set(window, "focused", Reflect.get(window, "focused") + 1);
          focus.call(this, options);
        };
      });
      const resting = await frame();
      await tap();
      expect(await marked()).toBe(1);
      expect(await page.evaluate(() => Reflect.get(window, "focused"))).toBe(0);
      expect(await focused()).toBe(false);
      expect(await frame(), "its frame shows").not.toBe(resting);
      // A person who writes already keeps the focus, and the next letters go below the block.
      await caret("Above", 5);
      await tap();
      expect(await marked()).toBe(1);
      expect(await focused()).toBe(true);
      await page.keyboard.type("hello");
      expect(await text()).toContain(`${source}\nhello\n`);
    } finally {
      await page.close();
    }
  },
  60_000,
);
