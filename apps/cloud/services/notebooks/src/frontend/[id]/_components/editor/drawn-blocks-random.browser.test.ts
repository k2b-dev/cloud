/**
 * Two people at random on a note full of blocks that are drawn in place of their source (#6944). One writes, clicks, uses
 * the keys, holds them down, composes, opens and closes sources, folds sections, cuts, copies, pastes, drops, deletes with
 * and without a key, and undoes. The other writes above the blocks, changes and deletes marked, open and resting ones,
 * also so that they are no block for a moment, and turns all of them into text and back with a line further up.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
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

/** WebKit needs over a second for a step. */
const STEPS = browserName === "webkit" ? 40 : 80;
const FORMULA = "$$\nE = mc^2\n$$";
/** The blocks that the other person changes. Each is there once. */
const CHANGED = {
  toc: directives.toc,
  formula: "$$\na = 1\n$$",
  data: KIND_SAMPLES.data,
  diagram: KIND_SAMPLES.mermaid,
  chart: directives.chart,
  query: directives.query,
  last: "$$\nb = 2\n$$",
};
type Changed = keyof typeof CHANGED;
/** Two equal blocks after each other, blocks with no line between them, one in a list, and one as the last thing. */
const noteOf = (blocks: Record<Changed, string>, title: string, line: string) =>
  [
    `# Two people${title}`,
    line,
    "First words.",
    blocks.toc,
    "## A part",
    "Second words.",
    `${FORMULA}\n${FORMULA}`,
    blocks.formula,
    "## The next part",
    "Third words.",
    `${blocks.data}\n${blocks.diagram}`,
    "- An item\n  ```math\n  a + b\n  ```",
    "Fourth words.",
    blocks.chart,
    blocks.query,
    "Last words.",
    blocks.last,
  ].join("\n\n");
const LINE = "Switch here.";
const note = noteOf(CHANGED, "", LINE);
const BLOCKS = 10;

/**
 * What two editors draw, without what comes a moment later: the marks of the spelling of a chart, and a diagram that is
 * still being drawn in one of them.
 */
const comparable = (both: { open: string[]; built: string[] }) => {
  const [open, built] = [both.open, both.built].map((entries) => entries.filter((entry) => !entry.includes("cm-lintRange")));
  const loads = (entry: string | undefined) => !!entry?.includes("Loading diagram");
  const without = (entries: string[]) =>
    entries.map((entry, index) => (loads(open![index]) || loads(built![index]) ? entry.split("|")[0]! : entry));
  return [without(open!), without(built!)];
};

/** A small generator with a fixed seed. What an undo takes back is fixed too (`undoStep`), so every run does the same. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

test.each([1, 2, 3, 4])(
  "no word, focus or block is lost, and undo leads back to the start, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    // Tall enough that the whole note is drawn.
    const page = await openNote(browser, server.url, note, "Two people", { width: 1280, height: 4000 }, { drawings: drawingsOf(note) });
    const errors = pageErrors(page);
    // Only Chromium lets a test write with an input method.
    const input = browserName === "chromium" ? await page.context().newCDPSession(page) : null;
    const text = () => page.evaluate(() => window.noteHarness.editorText());
    const settle = () => page.evaluate(() => window.noteHarness.settle());
    const state = () => page.evaluate(() => window.noteHarness.blocks());
    const block = () => page.locator(".cm-drawn-block").nth(Math.floor(next() * BLOCKS));
    const theirEdit = (from: number, to: number, insert: string) =>
      page.evaluate(([from, to, insert]) => window.noteHarness.edit(from, to, insert, "peer"), [from, to, insert] as const);
    /** What the other person has made of the note. With everything undone here, it is the text. */
    const theirs = { ...CHANGED };
    let title = "";
    let line = LINE;
    /** Blocks that were pasted here: a copy and the first one can no longer be told apart. */
    const copied = new Set<Changed>();
    let clipboard = "";
    /**
     * What the first person has deleted something in or beside. Two people who write and delete at the same character
     * leave open what undo leads back to, so the other person keeps away from there.
     */
    const changedHere = new Set<Changed | "line" | "title">();
    const besideHere = new Set<Changed>();
    /** A character that the other person has taken and writes again with the next change. */
    let owed: { kind: Changed; at: number; character: string } | null = null;
    let words = 0;
    /**
     * The shared history leaves out a step that it can no longer take exactly, because the other person has changed the
     * text around it. The rest of the note is then not the one of the start.
     */
    let leftOut = false;
    const undo = async () => {
      const took = await page.evaluate(() =>
        window.noteHarness.undo().then(
          () => true,
          (error: Error) => {
            if (!/input history (target|frame) is unavailable/.test(error.message)) throw error;
            return false;
          },
        ),
      );
      leftOut ||= !took;
    };
    const keep = async (key: string) => {
      const { selected } = await state();
      // An empty selection takes a whole line, which is no block of its own.
      if (selected) clipboard = selected;
      await page.keyboard.press(key);
    };
    /** At a block or at a line of text, whichever is there. */
    const drop = async (text: string) => {
      const target = next() < 0.6 ? block() : page.locator(".cm-line").nth(Math.floor(next() * 5));
      await settled(page);
      const box = (await target.isVisible()) ? await target.boundingBox() : null;
      await page.evaluate(
        ([text, x, y]) => {
          const data = new DataTransfer();
          data.setData("text/plain", text);
          const event = new DragEvent("drop", { clientX: x, clientY: y, bubbles: true, cancelable: true });
          // WebKit leaves it out of an event that a script makes.
          Object.defineProperty(event, "dataTransfer", { value: data });
          document.querySelector(".cm-content")!.dispatchEvent(event);
        },
        [text, box ? box.x + 12 : 200, box ? box.y + 4 : 100] as const,
      );
    };
    const actions = {
      text: () =>
        page.evaluate(
          (line) => {
            if (window.noteHarness.editorText().includes(line)) window.noteHarness.placeCaret(line, line.length);
          },
          pick(["First words.", "Second words.", "Third words.", "Fourth words.", "Last words."]),
        ),
      block: async () => {
        const target = block();
        if (!(await target.isVisible())) return;
        const box = (await target.boundingBox())!;
        // Above its content: a link, a button and the drawing of a chart keep a click, and the focus, for themselves.
        await page.mouse.click(box.x + 12, box.y + 4);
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
        const way = pick(["keys", "keys", "no key", input ? "composition" : "keys", "drop"]);
        if (way === "keys") await page.keyboard.type(`${word} `);
        else if (way === "no key") await page.keyboard.insertText(`${word} `);
        else if (way === "drop") await drop(`${word} `);
        else {
          for (const text of [word.slice(0, 1), word.slice(0, 4), word]) {
            await input!.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
            await settle();
          }
          await input!.send("Input.insertText", { text: word });
        }
        await settle();
        const now = await text();
        expect(now, `after ${done.join(" ")}`).toContain(word);
        expect(now.split(word).length, `${word} is there once after ${done.join(" ")}`).toBe(2);
      },
      enter: () => page.keyboard.press("Enter"),
      erase: () => page.keyboard.press(pick(["Backspace", "Delete"])),
      hold: async () => {
        const key = pick(["Backspace", "Delete"]);
        for (let time = 0; time < 4; time++) await page.keyboard.down(key);
        await page.keyboard.up(key);
      },
      command: () => page.evaluate((command) => void document.execCommand(command), pick(["delete", "forwardDelete"])),
      escape: () => page.keyboard.press("Escape"),
      move: () => page.keyboard.press(pick(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "ArrowUp", "ArrowDown", "Home", "End"])),
      select: () => page.keyboard.press(pick(["Shift+ArrowUp", "Shift+ArrowDown", "Shift+ArrowLeft", "Shift+ArrowRight"])),
      fold: async () => {
        const arrow = page.locator(".note-section-arrow").nth(Math.floor(next() * 3));
        if (await arrow.isVisible()) await arrow.click({ force: true });
      },
      cut: () => keep("ControlOrMeta+x"),
      copy: () => keep("ControlOrMeta+c"),
      paste: async () => {
        for (const kind of Object.keys(CHANGED) as Changed[]) if (clipboard.includes(theirs[kind])) copied.add(kind);
        await page.evaluate((text) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", text);
          document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
        }, clipboard);
      },
      undo,
      peer: async () => {
        if (changedHere.has("title")) return;
        const after = `# Two people${title}`;
        // The first person writes on this line at the moment.
        if (!(await text()).includes(after)) return;
        const word = pick([" soon", " later", " today"]);
        title += word;
        await page.evaluate(([after, word]) => window.noteHarness.peerType(after, word), [after, word] as const);
      },
      // A fence, a link definition or an HTML line above decides what the lines below it are.
      peerSwitch: async () => {
        if (changedHere.has("line")) return;
        const to = line === LINE ? pick(["```", "[words]: https://example.com", "<div>"]) : LINE;
        if (!(await text()).includes(`\n${line}\n\n`)) return;
        await page.evaluate(([find, insert]) => window.noteHarness.peerReplace(find, insert), [`\n${line}\n\n`, `\n${to}\n\n`] as const);
        line = to;
      },
      peerBlock: async () => {
        const now = await text();
        const { marked, open } = await state();
        const change = async (kind: Changed, at: number, length: number, insert: string) => {
          const source = theirs[kind];
          const start = now.indexOf(source);
          await theirEdit(start + at, start + at + length, insert);
          theirs[kind] = source.slice(0, at) + insert + source.slice(at + length);
        };
        const there = (kind: Changed) =>
          theirs[kind] !== "" && !copied.has(kind) && !changedHere.has(kind) && now.split(theirs[kind]).length === 2;
        if (owed) {
          const { kind, at, character } = owed;
          owed = null;
          if (there(kind) && !besideHere.has(kind)) await change(kind, at, 0, character);
          return;
        }
        const kinds = (Object.keys(CHANGED) as Changed[]).filter(there);
        // The blocks that the first person is at come first: there the most can be lost.
        const here = kinds.filter((kind) => theirs[kind] === marked || open.includes(theirs[kind]));
        const kind = here.length > 0 && next() < 0.8 ? pick(here) : pick(kinds);
        if (!kind) return;
        const source = theirs[kind];
        const last = source.length - 1;
        const what = pick(["middle", "behind", "last", "first", "last", "first", "retype", "gone"]);
        if (what === "middle" || besideHere.has(kind)) await change(kind, source.lastIndexOf("\n"), 0, " + 3");
        else if (what === "behind") await change(kind, source.length, 0, " ");
        else if (what === "gone") await (next() < 0.4 ? change(kind, 0, source.length, "") : undefined);
        else {
          const at = what === "first" ? 0 : last;
          await change(kind, at, 1, "");
          if (what !== "retype") owed = { kind, at, character: source[at]! };
          else await change(kind, at, 0, source[at]!);
        }
      },
    };
    const done: string[] = [];
    /**
     * What is drawn, marked and open, and what the blocks show, is what the text says now, as an editor that is built from
     * it finds it.
     */
    const isAsNew = async () => {
      const drawn = async () => comparable(await page.evaluate(() => window.noteHarness.besideNew()));
      let [open, built] = await drawn();
      // A diagram that is drawn again is empty for a moment.
      for (let wait = 0; wait < 20 && !Bun.deepEquals(open, built); wait++) {
        await page.waitForTimeout(100);
        [open, built] = await drawn();
      }
      expect(open, done.join(" ")).toEqual(built!);
    };
    const steps = [
      "text",
      "block",
      "block",
      "block",
      "open",
      "close",
      "write",
      "write",
      "write",
      "enter",
      "erase",
      "hold",
      "command",
      "escape",
      "move",
      "move",
      "move",
      "select",
      "fold",
      "cut",
      "copy",
      "paste",
      "undo",
      "peer",
      "peerSwitch",
      "peerBlock",
      "peerBlock",
      "peerBlock",
      "peerBlock",
    ] as const;
    try {
      await actions.text();
      for (let step = 0; step < STEPS; step++) {
        const last = done.at(-1);
        // Often the other person changes the very block that was just marked, and somebody writes before it is one again.
        const name =
          last === "block" && next() < 0.5
            ? "peerBlock"
            : last === "peerBlock" && owed && next() < 0.7
              ? pick(["peerBlock", "peerBlock", "peerBlock", "write", "paste", "enter", "erase"] as const)
              : pick(steps);
        done.push(name);
        const before = await state();
        const was = await text();
        const gone = Object.values(theirs).filter((source) => !source).length;
        await page.evaluate(() => window.noteHarness.undoStep());
        await actions[name]();
        await settle();
        if (name !== "undo" && !name.startsWith("peer")) {
          const now = await text();
          let [from, end] = [0, 0];
          while (from < Math.min(was.length, now.length) && was[from] === now[from]) from++;
          while (end < Math.min(was.length, now.length) - from && was.at(-1 - end) === now.at(-1 - end)) end++;
          const to = was.length - end;
          for (const [key, source] of to > from ? Object.entries({ ...theirs, line, title: `# Two people${title}` }) : []) {
            const at = was.indexOf(source);
            const edge = key in theirs ? 0 : 2;
            if (at >= 0 && from < at + source.length + edge && to > at - edge) changedHere.add(key as Changed);
            else if (at >= 0 && from <= at + source.length + 2 && to >= at - 2) besideHere.add(key as Changed);
          }
        }
        expect(
          await page.evaluate(() => document.querySelector(".cm-content")!.contains(document.activeElement)),
          `the focus is in the note after ${done.join(" ")}`,
        ).toBe(true);
        // A letter, Enter or a paste takes no drawn block away, and a deletion only the marked one. Only a longer
        // selection is replaced.
        const deletes = ["erase", "hold", "command", "cut"].includes(name);
        if ((deletes || ["write", "enter", "paste"].includes(name)) && (before.selected === "" || before.selected === before.marked)) {
          const now = await text();
          for (const source of before.drawn)
            if (!deletes || source !== before.marked) expect(now, `after ${done.join(" ")}`).toContain(source);
        }
        // What shows a frame is marked and selected whole, and no click and no key that only moves shows a source.
        const after = await state();
        expect(await page.locator(".cm-drawn-block--marked").count(), done.join(" ")).toBe(after.marked === null ? 0 : 1);
        if (after.marked !== null) expect(after.selected, done.join(" ")).toBe(after.marked);
        if (["block", "text", "move", "select", "escape", "copy", "fold"].includes(name))
          expect(after.open.length, done.join(" ")).toBeLessThanOrEqual(before.open.length);
        // Nobody else ends a mark or closes a source, short of deleting the block, or opens the source of a marked one.
        if (["peer", "peerBlock"].includes(name) && Object.values(theirs).filter((source) => !source).length === gone) {
          expect(after.open.length, done.join(" ")).toBeGreaterThanOrEqual(before.open.length);
          if (before.keeps) expect([after.keeps, after.open.length], done.join(" ")).toEqual([true, before.open.length]);
        }
        await isAsNew();
      }
      const start = () => noteOf(theirs, title, line);
      for (let step = 0; step < STEPS * 3 && !leftOut && (await text()) !== start(); step++) await undo();
      if (!leftOut) {
        expect(await text(), done.join(" ")).toBe(start());
        if (line !== LINE) await actions.peerSwitch();
        expect(await text()).toBe(start());
      }
      // Every line and block is at its place, with nothing folded away. The dots open a section also when text has come
      // between them and the heading, which the arrow of the heading no longer does. A section can have folded ones in it.
      const dots = page.locator(".cm-foldPlaceholder");
      while ((await dots.count()) > 0) await dots.first().click({ force: true });
      for (let open = await page.locator(".cm-block-source-toggle button").count(); open > 0; open--) await actions.close();
      expect(await page.locator(".cm-block-source-toggle").count()).toBe(0);
      await isAsNew();
      const { drawn } = await state();
      expect(await page.locator(".cm-drawn-block").count(), done.join(" ")).toBe(drawn.length);
      // With a step left out, the text need not have a block: the line further up can still make code of all of it.
      if (!leftOut) expect(drawn.length, done.join(" ")).toBeGreaterThan(0);
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => window.noteHarness.blockDrift())).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  120_000,
);
