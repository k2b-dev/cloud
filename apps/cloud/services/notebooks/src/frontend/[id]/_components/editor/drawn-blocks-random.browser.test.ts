/**
 * Two people at random on a note full of blocks that are drawn in place of their source (#6944): one writes, clicks,
 * uses the keys, opens and closes sources, deletes and undoes; the other writes above the blocks, changes one of them and
 * turns all of them into text and back with a line further up.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { directives, drawingsOf, KIND_SAMPLES } from "./every-kind.fixture";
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

const STEPS = 60;
const FORMULA = "$$\nE = mc^2\n$$";
/** Two equal ones after each other, blocks with no line between them, one in a list, and one as the last thing. */
const note = [
  "# Two people",
  "Switch here.",
  "First words.",
  directives.toc,
  "Second words.",
  `${FORMULA}\n${FORMULA}`,
  "Third words.",
  `${KIND_SAMPLES.data}\n${KIND_SAMPLES.mermaid}`,
  "- An item\n  ```math\n  a + b\n  ```",
  "Fourth words.",
  directives.chart,
  directives.query,
  "Last words.",
  FORMULA,
].join("\n\n");
const BLOCKS = 9;
/** The entries of `besideNew` that say where something is drawn; the others show results that a new editor waits for. */
const isPlace = (entry: string) => /^\d+: /.test(entry);

/** A small generator with a fixed seed, so every run does the same. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

test.each([1, 2, 3])(
  "no word, focus or block is lost, and undo leads back to the start, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    // Tall enough that the whole note is drawn.
    const page = await openNote(browser, server.url, note, "Two people", { width: 1280, height: 3600 }, { drawings: drawingsOf(note) });
    const errors = pageErrors(page);
    const text = () => page.evaluate(() => window.noteHarness.editorText());
    const settle = () => page.evaluate(() => window.noteHarness.settle());
    const block = () => page.locator(".cm-drawn-block").nth(Math.floor(next() * BLOCKS));
    let theirs = "";
    let switched = "Switch here.";
    let words = 0;
    /** What a step may do to the blocks: only the second press of a key that deletes takes one away. */
    const actions = {
      text: () =>
        page.evaluate(
          (line) => window.noteHarness.placeCaret(line, line.length),
          pick(["First words.", "Second words.", "Third words.", "Fourth words.", "Last words."]),
        ),
      block: async () => {
        const target = block();
        if (!(await target.isVisible())) return;
        const box = (await target.boundingBox())!;
        // Beside its content, where no link and no button stands.
        await page.mouse.click(box.x + 3, box.y + box.height / 2);
      },
      open: async () => {
        const button = block().locator(".cm-drawn-block__toggle button");
        if (await button.isVisible()) await button.click();
      },
      close: async () => {
        const button = page.locator(".cm-block-source-toggle button").first();
        if (await button.isVisible()) await button.click();
      },
      write: async () => {
        const word = `word${seed}x${++words}`;
        await page.keyboard.type(`${word} `);
        await settle();
        expect((await text()).split(word).length - 1, `${word} is there once after ${done.join(" ")}`).toBe(1);
      },
      enter: () => page.keyboard.press("Enter"),
      erase: () => page.keyboard.press(pick(["Backspace", "Delete"])),
      escape: () => page.keyboard.press("Escape"),
      move: () => page.keyboard.press(pick(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "ArrowUp", "ArrowDown", "Home", "End"])),
      select: () => page.keyboard.press(pick(["Shift+ArrowUp", "Shift+ArrowDown", "Shift+ArrowLeft", "Shift+ArrowRight"])),
      undo: () => page.evaluate(() => window.noteHarness.undo()),
      peer: async () => {
        const after = `# Two people${theirs}`;
        // The first person writes on this line at the moment.
        if (!(await text()).includes(after)) return;
        const word = pick([" soon", " later", " today"]);
        theirs += word;
        await page.evaluate(([after, word]) => window.noteHarness.peerType(after, word), [after, word] as const);
      },
      // A fence, a link definition or an HTML line above decides what the lines below it are.
      peerSwitch: async () => {
        const to = switched === "Switch here." ? pick(["```", "[words]: https://example.com", "<div>"]) : "Switch here.";
        if (!(await text()).includes(`\n${switched}\n\n`)) return;
        await page.evaluate(([find, insert]) => window.noteHarness.peerReplace(find, insert), [
          `\n${switched}\n\n`,
          `\n${to}\n\n`,
        ] as const);
        switched = to;
      },
    };
    const done: string[] = [];
    const steps = [
      "text",
      "block",
      "block",
      "open",
      "close",
      "write",
      "write",
      "write",
      "enter",
      "erase",
      "erase",
      "escape",
      "move",
      "move",
      "move",
      "select",
      "undo",
      "peer",
      "peerSwitch",
    ] as const;
    try {
      await actions.text();
      for (let step = 0; step < STEPS; step++) {
        const name = pick(steps);
        done.push(name);
        await actions[name]();
        await settle();
        expect(
          await page.evaluate(() => document.querySelector(".cm-content")!.contains(document.activeElement)),
          `the focus is in the note after ${done.join(" ")}`,
        ).toBe(true);
        // What is drawn, marked and open is what the text says now, as an editor that is built from it finds it. Every second
        // step, because WebKit is slow to build one.
        if (step % 2 === 0) continue;
        const { open, built } = await page.evaluate(() => window.noteHarness.besideNew());
        expect(open.filter(isPlace), done.join(" ")).toEqual(built.filter(isPlace));
      }
      const start = () => note.replace("# Two people", `# Two people${theirs}`).replace("Switch here.", switched);
      for (let step = 0; step < STEPS * 3 && (await text()) !== start(); step++) await page.evaluate(() => window.noteHarness.undo());
      if (switched !== "Switch here.") await actions.peerSwitch();
      expect(await text(), done.join(" ")).toBe(note.replace("# Two people", `# Two people${theirs}`));
      for (let open = await page.locator(".cm-block-source-toggle button").count(); open > 0; open--) await actions.close();
      expect(await page.locator(".cm-block-source-toggle").count()).toBe(0);
      expect(await page.locator(".cm-drawn-block").count(), done.join(" ")).toBe(BLOCKS);
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => window.noteHarness.blockDrift())).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  120_000,
);
