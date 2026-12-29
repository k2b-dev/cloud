/**
 * Every edit that a person can make beside and in a block that is drawn in place of its source (#6944). The drawing must
 * not change what an edit does: the note gets the same text as in the source view, which draws nothing.
 */
import type { CDPSession, Page } from "playwright";
import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import { DRAWN_BLOCKS } from "./every-kind.fixture";

/** Where the caret stands, or what is selected up to the block: one line beside it or two, with the break between the two.
 *  `<B>` is the block, which begins and ends a line. */
type Place = "above" | "below" | "start" | "end" | "line above" | "line below" | "lines above" | "lines above, backward" | "lines below";
export type Case = { name: string; note: string; from: number; to: number; places: readonly Place[] };

const FENCE = "```math\na + b\n```";
const indented = (source: string, prefix: string) => source.replace(/^/gm, prefix);
const at = (name: string, note: string, source: string, places: readonly Place[] = ["above", "below"]): Case => {
  const from = note.indexOf("<B>");
  return { name, note: note.replace("<B>", () => source), from, to: from + source.length, places };
};

export const CASES: Case[] = [
  ...Object.entries({ ...DRAWN_BLOCKS, "one line": "$$a + b$$" }).map(([kind, source]) =>
    at(kind, "# Title\n\nFirst\nAbove\n<B>\nBelow\nLast\nEnd", source),
  ),
  at("formula, between empty lines", "Above\n\n<B>\n\nBelow", DRAWN_BLOCKS.formula, ["above", "below", "start", "end"]),
  at("diagram, between empty lines", "Above\n\n<B>\n\nBelow", DRAWN_BLOCKS.diagram),
  at("contents, between empty lines", "Above\n\n<B>\n\nBelow", DRAWN_BLOCKS.toc),
  at("list", "Costs $n$\n\n- One\n- An item\n<B>\n- Next item\n- Last", indented(FENCE, "  "), ["above", "below", "start", "end"]),
  at("nested list", "Costs $n$\n\n1. One\n   - An item\n<B>\n2. Next item", indented(FENCE, "     ")),
  at("quote", "Costs $n$\n\n> A quote\n<B>\n> More\n\nEnd", indented(FENCE, "> "), ["above", "below", "end"]),
  at("two blocks", `Above\n$$\nz\n$$\n<B>\nBelow`, DRAWN_BLOCKS.diagram, ["below"]),
  at("start of the note", "<B>\nBelow", DRAWN_BLOCKS.formula, ["below", "start"]),
  at("end of the note", "Above\n<B>", DRAWN_BLOCKS.formula, ["above", "end"]),
  at("block alone", "<B>", DRAWN_BLOCKS.formula, ["start", "end"]),
  at("table", "| a | b |\n| - | - |\n| 1 | 2 |\n\n<B>\n\n| c | d |\n| - | - |\n| 3 | 4 |", DRAWN_BLOCKS.formula),
  at("sections", "## One\n\nWords\n\n<B>\n\n## Two\n\nMore", DRAWN_BLOCKS.formula),
];

const selectionOf = ({ note, from, to }: Case, place: Place): [anchor: number, head: number] => {
  const above = note.lastIndexOf("\n", from - 2);
  const below = `${note}\n`.indexOf("\n", to + 1);
  if (place === "line above") return [above + 1, from];
  if (place === "lines above") return [note.lastIndexOf("\n", above - 1) + 1, from];
  if (place === "lines above, backward") return [from, note.lastIndexOf("\n", above - 1) + 1];
  if (place === "line below") return [to, below];
  if (place === "lines below") return [to, `${note}\n`.indexOf("\n", below + 1)];
  const caret = { above: from - 1, below: to + 1, start: from, end: to }[place];
  return [caret, caret];
};

const inputs = new WeakMap<Page, Promise<CDPSession>>();
const input = (page: Page) => {
  const known = inputs.get(page) ?? page.context().newCDPSession(page);
  inputs.set(page, known);
  return known;
};
const frames = (page: Page) =>
  page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const command = (name: string) => (page: Page) => page.evaluate((name) => void document.execCommand(name), name);
const press = (key: string) => (page: Page) => page.keyboard.press(key);
const held = (key: string) => async (page: Page) => {
  for (let time = 0; time < 4; time++) await page.keyboard.down(key);
  await page.keyboard.up(key);
};
const then =
  (...steps: ((page: Page) => Promise<unknown>)[]) =>
  async (page: Page) => {
    for (const [index, step] of steps.entries()) {
      if (index > 0) await frames(page);
      await step(page);
    }
  };
const paste = (text: string) => (page: Page) =>
  page.evaluate((text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
/** At the caret, so that it hits the same place of the text in both views. */
const drop = (text: string) => (page: Page) =>
  page.evaluate((text) => {
    const { anchorNode, anchorOffset } = getSelection()!;
    const line = (anchorNode instanceof Element ? anchorNode : anchorNode!.parentElement!).closest(".cm-line")!.getBoundingClientRect();
    const range = document.createRange();
    range.setStart(anchorNode!, anchorOffset);
    const box = range.getClientRects()[0];
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", text);
    const event = new DragEvent("drop", {
      clientX: box ? box.left : line.left + 8,
      clientY: line.top + 8,
      bubbles: true,
      cancelable: true,
    });
    // WebKit leaves it out of an event that a script makes.
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    document.querySelector(".cm-content")!.dispatchEvent(event);
  }, text);

export const EDITS: Record<string, (page: Page) => Promise<unknown>> = {
  letter: press("z"),
  words: (page) => page.keyboard.type("two words"),
  "text without a key": (page) => page.keyboard.insertText("hi"),
  Enter: press("Enter"),
  "Shift+Enter": press("Shift+Enter"),
  Backspace: press("Backspace"),
  Delete: press("Delete"),
  "Backspace held": held("Backspace"),
  "Delete held": held("Delete"),
  "delete a word back": press("ControlOrMeta+Backspace"),
  "delete a word": press("ControlOrMeta+Delete"),
  "the browser deletes back": command("delete"),
  "the browser deletes": command("forwardDelete"),
  "the browser deletes back twice": then(command("delete"), command("delete")),
  "paste a line": paste("pasted"),
  "paste lines": paste("one\ntwo\nthree"),
  "cut back": then(press("Shift+ArrowLeft"), press("ControlOrMeta+x")),
  cut: then(press("Shift+ArrowRight"), press("ControlOrMeta+x")),
  drop: drop("dropped "),
  "undo and redo": then(
    press("z"),
    (page) => page.evaluate(() => window.noteHarness.undo()),
    (page) => page.evaluate(() => window.noteHarness.redo()),
  ),
  "a line up": press("Alt+ArrowUp"),
  "a line down": press("Alt+ArrowDown"),
  "numbered list": press("ControlOrMeta+Shift+Digit7"),
  "bullet list": press("ControlOrMeta+Shift+Digit8"),
  indent: press("Tab"),
  outdent: press("Shift+Tab"),
  // Only Chromium lets a test write with an input method, and delete with a key that has no name.
  ...(browserName === "chromium"
    ? {
        "a composed word": async (page: Page) => {
          for (const text of ["に", "にほ", "日本"]) {
            await (await input(page)).send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
            await frames(page);
          }
          await (await input(page)).send("Input.insertText", { text: "日本" });
        },
        "a key without a name deletes back": async (page: Page) => {
          const key = { key: "Unidentified", windowsVirtualKeyCode: 229 };
          await (await input(page)).send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: ["deleteBackward"] });
          await (await input(page)).send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
        },
      }
    : {}),
};

/** What another person does to the block while the caret of this one stands beside it. */
export const THEIRS: Record<string, (block: Case) => { from: number; to: number; insert: string }> = {
  "changes the first line": ({ from }) => ({ from, to: from + 1, insert: "" }),
  "changes the last line": ({ to }) => ({ from: to - 1, to, insert: "" }),
  "writes in front": () => ({ from: 0, to: 0, insert: "New line\n\n" }),
  "writes behind": ({ to }) => ({ from: to, to, insert: " " }),
  "removes it": ({ from, to }) => ({ from, to, insert: "" }),
};

/** Makes one edit in one view. */
export const play = async (page: Page, { block, place, edit, theirs }: { block: Case; place: Place; edit: string; theirs?: string }) => {
  const before = await page.evaluate(
    async ([note, anchor, head, theirs]) => {
      const { noteHarness } = window;
      const drawn = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      noteHarness.reset(note);
      noteHarness.caret(anchor, head);
      await drawn();
      if (theirs) noteHarness.edit(theirs.from, theirs.to, theirs.insert, "peer");
      if (theirs) await drawn();
      return { text: noteHarness.editorText(), drawn: noteHarness.blocks().drawn.length };
    },
    [block.note, ...selectionOf(block, place), theirs ? THEIRS[theirs]!(block) : null] as const,
  );
  await EDITS[edit]!(page);
  const after = await page.evaluate(async () => {
    const { noteHarness } = window;
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const text = noteHarness.editorText();
    const { drawn, head } = noteHarness.blocks();
    // Tab leads out of the text, and then every source closes.
    const writing = document.activeElement === document.querySelector(".cm-content");
    return { text, hidden: writing && drawn.some(([from, to]) => from <= head && head <= to) };
  });
  const back = await page.evaluate(async (start) => {
    for (let step = 0; step < 6 && window.noteHarness.editorText() !== start; step++) await window.noteHarness.undo();
    return window.noteHarness.editorText();
  }, before.text);
  return { drawn: before.drawn, start: before.text, ...after, back };
};
