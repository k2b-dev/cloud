/**
 * Random clicks, keys, menus and undo in a note with every kind of block, while a second person writes too. The editor
 * keeps a table as it is drawn (#6943), so at the end the note must read, and look, as if it had just opened.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { openNote } from "./long-note.browser";
import { shortNote, writingLine } from "./long-note.fixture";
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

const STEPS = 50;
/** The end of the note, where only the second person writes. */
const THEIR_LINE = "A quote with **strong** words";

/** A small generator with a fixed seed, so every run does the same. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

test.each([1, 2])(
  "random writing beside a second person ends, once undone, as the note began, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    // Tall enough that the whole note is drawn.
    const page = await openNote(browser, server.url, shortNote, writingLine(1), { width: 1280, height: 3200 });
    const errors = pageErrors(page);
    const drawn = () =>
      page.evaluate(() =>
        [...document.querySelector(".cm-content")!.children]
          .filter((block) => !block.classList.contains("cm-gap"))
          .map((block) => {
            const cells = [...block.querySelectorAll<HTMLElement>(".k2b-ste-cell, .k2b-ste-field")].map(
              (cell) => cell.dataset.raw ?? cell.textContent,
            );
            return [block.className, block.textContent, ...cells].join("|");
          }),
      );
    /** The second person's words, each behind a word that nobody else edits. */
    let theirs = "";
    const peerWord = async () => {
      const at = `${THEIR_LINE}${theirs}`;
      theirs += pick([" soon", " later", " today"]);
      await page.evaluate(([after, text]) => window.noteHarness.peerType(after, text), [
        at,
        theirs.slice(at.length - THEIR_LINE.length),
      ] as const);
    };
    const cell = () => page.locator(`.k2b-ste-cell[data-r="${1 + Math.floor(next() * 5)}"][data-c="${Math.floor(next() * 3)}"]`).first();
    /** Near the end of the line that begins like this, whatever was written in it before. Without one the caret stays. */
    const caretIn = (start: string) =>
      page.evaluate((start) => {
        const line = window.noteHarness
          .text()
          .split("\n")
          .find((line) => line.startsWith(start));
        if (line) window.noteHarness.placeCaret(line, Math.max(start.length, line.length - 3));
      }, start);
    const actions = {
      text: () => caretIn("Write here"),
      cell: () => cell().click({ position: { x: 14, y: 12 } }),
      heading: () => page.locator(".cm-line").first().click(),
      list: () => caretIn("- [ ] "),
      write: () => page.keyboard.type(pick(["ab", "warm words ", "12", "x"])),
      erase: () => page.keyboard.press("Backspace"),
      enter: () => page.keyboard.press("Enter"),
      tab: () => page.keyboard.press("Tab"),
      move: () => page.keyboard.press(pick(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "End", "Home"])),
      menu: async () => {
        const grip = page.locator('.k2b-ste-columnMenu[data-c="1"]').first();
        // The grip shows once the pointer is over its column.
        await page.locator('.k2b-ste-cell[data-r="1"][data-c="1"]').first().hover();
        await grip.click();
        await page.getByRole("menu").first().waitFor();
        await page.keyboard.press("Escape");
      },
      undo: () => page.evaluate(() => window.noteHarness.undo()),
      peer: peerWord,
      line: () => inLine(".k2b-ste-line-input"),
      formula: async () => {
        await inLine(".k2b-ste-line-formula");
        await page.keyboard.type(pick(["Price + 1", "B2 * 2", "SUM(Quantity)"]));
      },
    };
    /** Presses something in the line above the table of the chosen cell. */
    const inLine = async (part: string) => {
      const target = page.locator(`.k2b-ste-line[data-active] ${part}`);
      if (!(await target.count())) await cell().click({ position: { x: 14, y: 12 } });
      await target.click();
    };
    const done: string[] = [];
    try {
      for (let step = 0; step < STEPS; step++) {
        const name = pick([
          "text",
          "cell",
          "cell",
          "heading",
          "list",
          "write",
          "write",
          "write",
          "write",
          "erase",
          "enter",
          "tab",
          "move",
          "menu",
          "undo",
          "peer",
          "line",
          "line",
          "formula",
        ] as const);
        done.push(name);
        await actions[name]();
      }
      expect(done).toContain("line");
      expect(done).toContain("formula");
      let before = "";
      for (let step = 0; step < STEPS * 2; step++) {
        const text = await page.evaluate(() => window.noteHarness.text());
        if (text === before) break;
        before = text;
        await page.evaluate(() => window.noteHarness.undo());
      }
      const expected = shortNote.replace(THEIR_LINE, `${THEIR_LINE}${theirs}`);
      expect(await page.evaluate(() => window.noteHarness.text()), done.join(" ")).toBe(expected);
      expect(await page.evaluate(() => window.noteHarness.editorText())).toBe(expected);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      // The previews of the last text arrive after the pause.
      await page.waitForTimeout(600);
      await page.waitForFunction(() => window.noteHarness.blockDrift().length === 0);
      const followed = await drawn();
      await page.evaluate(() => window.noteHarness.setRich(false));
      await page.evaluate(() => window.noteHarness.setRich(true));
      await page.waitForFunction((blocks) => document.querySelector(".cm-content")!.children.length >= blocks, followed.length);
      let fresh = await drawn();
      for (let wait = 0; wait < 20 && JSON.stringify(fresh) !== JSON.stringify(followed); wait++) {
        await page.waitForTimeout(100);
        fresh = await drawn();
      }
      expect(followed, done.join(" ")).toEqual(fresh);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);
