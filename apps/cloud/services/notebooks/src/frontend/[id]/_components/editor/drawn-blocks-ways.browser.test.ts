/**
 * Every way that text, a deletion or a caret can come to a block (#6944), at every place beside one: each state below
 * meets each way. What has to happen is not listed for each case. It follows from the one rule that `afterwards` and
 * `check` spell out:
 *
 * - Text goes to a line of its own beside a marked block, and in place anywhere else.
 * - The first press of a deletion at a block marks it, and a new press removes it whole. A key that is held is one press.
 * - A block that is not marked is never changed, also when it is folded away.
 * - The caret is never at a hidden source: the block is marked and selected whole, or the caret stands beside it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, CDPSession, Page } from "playwright";
import { browserName, launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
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

const { formula, data, toc, chart, query, map, diagram } = DRAWN_BLOCKS;
const WORD = "hello";
const TABLE = "| A | B |\n| - | - |\n| 1 | 2 |";

const editor = (page: Page) => {
  const settle = () => page.evaluate(() => window.noteHarness.settle());
  return {
    page,
    settle,
    press: async (...keys: string[]) => {
      for (const key of keys) await page.keyboard.press(key);
      await settle();
    },
    /** A key that stays down: every event after the first one is a repeat. */
    hold: async (key: string) => {
      for (let time = 0; time < 5; time++) await page.keyboard.down(key);
      await page.keyboard.up(key);
      await settle();
    },
    command: async (command: "delete" | "forwardDelete", times = 1) => {
      for (let time = 0; time < times; time++) {
        await page.evaluate((command) => document.execCommand(command), command);
        await settle();
      }
    },
    clipboard: async (type: "paste" | "drop", text: string) => {
      const block = page.locator(".cm-drawn-block").first();
      const box = type === "drop" && (await block.isVisible()) ? await block.boundingBox() : null;
      await page.evaluate(
        ([type, text, x, y]) => {
          const data = new DataTransfer();
          if (text) data.setData("text/plain", text);
          const init = { bubbles: true, cancelable: true, clientX: x, clientY: y };
          const event = type === "drop" ? new DragEvent("drop", init) : new ClipboardEvent("paste", { ...init, clipboardData: data });
          // WebKit leaves it out of an event that a script makes.
          if (type === "drop") Object.defineProperty(event, "dataTransfer", { value: data });
          // Beside the drawing of a block. The drawing itself takes nothing that is dropped on it.
          document.querySelector(".cm-content")!.dispatchEvent(event);
        },
        [type, text, box ? box.x + 12 : 60, box ? box.y + 4 : 60] as const,
      );
      await settle();
    },
    caret: (at: number) => page.evaluate((at) => window.noteHarness.placeCaret(window.noteHarness.editorText(), at), at),
    theirs: (from: number, to: number, insert = "") =>
      page.evaluate(([from, to, insert]) => window.noteHarness.edit(from, to, insert, "peer"), [from, to, insert] as const),
    /** Takes steps back, or makes them again, until the note is `wanted`. */
    history: (step: "undo" | "redo", wanted: string) =>
      page.evaluate(
        async ([step, wanted]) => {
          const { editorText, settle } = window.noteHarness;
          for (let count = 0; count < 8 && editorText() !== wanted; count++) await window.noteHarness[step]();
          await settle();
          return editorText();
        },
        [step, wanted] as const,
      ),
  };
};
type Editor = ReturnType<typeof editor>;

/** What a person has in front of them. */
type Note = {
  text: string;
  /** Where the caret is: behind the marked block, too. */
  at: number;
  blocks: (readonly [from: number, to: number])[];
  marked: number | null;
  folded: boolean;
};
const read = async ({ page }: Editor) => {
  const { text, places, marked, selected, caret, open, cell, shown, framed } = await page.evaluate(() => {
    const cell = document.activeElement?.closest<HTMLElement>(".k2b-ste-cell");
    return {
      text: window.noteHarness.editorText(),
      ...window.noteHarness.blocks(),
      cell: cell ? `${cell.dataset.r}/${cell.dataset.c}` : null,
      shown: document.querySelectorAll(".cm-drawn-block").length,
      framed: document.querySelectorAll(".cm-drawn-block--marked").length,
    };
  });
  const index = places.findIndex(([, to]) => marked !== null && to === caret);
  const folded = places.length > 0 && shown === 0;
  const note: Note = { text, at: caret, blocks: places, marked: index < 0 ? null : index, folded };
  return { note, selected, open, cell, framed };
};

const isAbove = ({ at, blocks, marked }: Note) => marked === null && at === 0 && blocks[0]?.[0] === 0;
const replace = (note: Note, from: number, to: number, insert = ""): Note => {
  const shift = insert.length - (to - from);
  const blocks = note.blocks
    .filter((block) => from === to || block[0] < from || block[1] > to)
    .map(([start, end]) => (start >= to ? ([start + shift, end + shift] as const) : ([start, end] as const)));
  return { ...note, text: note.text.slice(0, from) + insert + note.text.slice(to), at: from + insert.length, blocks, marked: null };
};
/** Text goes to the caret, or to a line of its own beside a block. */
const write = (note: Note, text: string): Note => {
  if (isAbove(note)) return { ...replace(note, 0, 0, `${text}\n`), at: text.length };
  const beside = note.marked !== null || note.blocks.some(([, to]) => to === note.at);
  return replace(note, note.at, note.at, beside ? `\n${text}` : text);
};
const erase = (note: Note, forward: boolean): Note => {
  const { at, blocks, marked, text } = note;
  if (marked !== null) return replace(note, ...blocks[marked]!);
  const next =
    isAbove(note) && forward
      ? 0
      : blocks.findIndex(([from, to]) => (forward ? at === from - 1 : at === to + 1) || (at === to && (!forward || at < text.length)));
  if (next >= 0) return { ...note, at: blocks[next]![1], marked: next, folded: false };
  const from = forward ? at : at - 1;
  return from < 0 || from >= text.length ? note : replace(note, from, from + 1);
};
const times = (count: number, step: (note: Note) => Note) => (note: Note) => {
  for (let time = 0; time < count; time++) note = step(note);
  return note;
};
const held = (forward: boolean) => (note: Note) => {
  note = erase(note, forward);
  for (let time = 1; time < 5 && note.marked === null; time++) note = erase(note, forward);
  return note;
};
/** Without a selection, cutting takes the line of the caret. */
const cut = (note: Note): Note => {
  if (isAbove(note)) return note;
  if (note.marked !== null || note.blocks.some(([, to]) => to === note.at)) return erase(note, false);
  const from = note.text.lastIndexOf("\n", note.at - 1) + 1;
  const end = note.text.indexOf("\n", note.at);
  const rest = replace(note, from, end < 0 ? note.text.length : end + 1);
  // The caret would be hidden at the block that comes up.
  const next = rest.blocks.findIndex(([start]) => start === rest.at && start > 0);
  return next < 0 ? rest : { ...rest, marked: next, at: rest.blocks[next]![1] };
};

type State = {
  note: string;
  folded?: true;
  starts: "marked" | "above" | "caret";
  reach: (editor: Editor, note: string) => Promise<unknown>;
};
const place = (note: string, at: number, ...keys: string[]): Omit<State, "starts"> => ({
  note,
  reach: async ({ caret, press }) => {
    await caret(at);
    await press(...keys);
  },
});
const TABLE_BELOW = `Above\n${formula}\n${TABLE}\n\nEnd`;
const LIST = "- An item\n  ```math\n  a + b\n  ```\n- Next item";
const QUOTE = "> A quote\n> ```math\n> a + b\n> ```\n> More of it";
/** Undo brings the mark back after somebody has changed an edge of the block. */
const undone = (source: string, edit: (from: number, to: number) => readonly [from: number, to: number, insert?: string]): State => {
  const note = `Above\n${source}\nBelow`;
  return {
    note,
    starts: "marked",
    reach: async ({ caret, press, page, theirs, history }) => {
      const from = note.indexOf(source);
      const to = from + source.length;
      await caret(to + 1);
      await press("Backspace");
      await page.keyboard.type(WORD);
      await theirs(...edit(from, to));
      const [at, end, insert = ""] = edit(from, to);
      const edited = note.slice(0, at) + insert + note.slice(end);
      expect(await history("undo", edited)).toBe(edited);
    },
  };
};
/** Undo brings a removed block back, and somebody has written in its place since. */
const broughtBack = (source: string, insert: string): State => {
  const note = `Above\n${source}\nBelow`;
  return {
    note,
    starts: "marked",
    reach: async ({ caret, press, theirs, history }) => {
      const from = note.indexOf(source);
      await caret(from + source.length + 1);
      await press("Backspace", "Backspace");
      await theirs(from, from, insert);
      const back = `Above\n${source}${insert}\nBelow`;
      expect(await history("undo", back)).toBe(back);
    },
  };
};
const STATES: Record<string, State> = {
  marked: { ...place(`Above\n${formula}\nBelow`, 5, "ArrowDown"), starts: "marked" },
  "above the first block": { ...place(`${data}\nBelow`, 0), starts: "above" },
  "below the last block": { ...place(`Above\n${toc}\n`, `Above\n${toc}\n`.length), starts: "caret" },
  "in the text below": { ...place(`Above\n${chart}\nBelow`, `Above\n${chart}\n`.length), starts: "caret" },
  "in the text above": { ...place(`Above\n${query}\nBelow`, 5), starts: "caret" },
  "between two blocks": { ...place(`Above\n${formula}\n\n${data}\nBelow`, `Above\n${formula}\n`.length), starts: "caret" },
  "above two blocks and no text": { ...place(`${diagram}\n${formula}`, 0), starts: "above" },
  "on the only block": { ...place(data, 0, "ArrowDown"), starts: "marked" },
  "in a list": { ...place(LIST, 3, "ArrowDown"), starts: "marked" },
  "in a quote": { ...place(QUOTE, 3, "ArrowDown"), starts: "marked" },
  "above a table": { ...place(TABLE_BELOW, 5, "ArrowDown"), starts: "marked" },
  "behind a folded section": {
    folded: true,
    note: `Above\n\n## Folded\n\nInside\n\n${diagram}`,
    starts: "caret",
    reach: async ({ page, caret, press, settle }, note) => {
      await caret(3);
      await page.locator(".cm-line", { hasText: "Folded" }).locator(".note-section-arrow").click({ force: true });
      await settle();
      await caret(note.length);
      await press();
    },
  },
  "undone, a space behind it": undone(formula, (_from, to) => [to, to, " "]),
  "undone, its last character gone": undone(data, (_from, to) => [to - 1, to]),
  "undone, its first character gone": undone(diagram, (from) => [from, from + 1]),
  "undone, a word in front of it": undone(map, (from) => [from, from, "Hi"]),
  "removed and undone, a word in its place": broughtBack(formula, "Hi"),
};

/**
 * `afterwards`: `null` where only the text is known to stay, as with keys that move.
 * `native`: the browser deletes on its own. `command`: a script asks it to.
 */
type Way = {
  act: (editor: Editor) => Promise<unknown>;
  afterwards: ((note: Note) => Note) | null;
  only?: "chromium";
  native?: true;
  command?: true;
};
const compose = async ({ page, settle }: Editor, ...steps: string[]) => {
  const input = await inputOf(page);
  for (const text of steps) {
    await input.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await settle();
  }
  await input.send("Input.insertText", { text: steps.at(-1)! });
  await settle();
};
const inputs = new WeakMap<Page, CDPSession>();
const inputOf = async (page: Page) => {
  const input = inputs.get(page) ?? (await page.context().newCDPSession(page));
  inputs.set(page, input);
  return input;
};
/** The key of a phone's keyboard has no name, and the browser deletes on its own. */
const namelessKey = async ({ page, settle }: Editor, command: string, presses: number) => {
  const input = await inputOf(page);
  const key = { key: "Unidentified", windowsVirtualKeyCode: 229 };
  for (let press = 0; press < presses; press++) {
    await input.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: [command] });
    await input.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }
  await settle();
};
const changed = (source: string) => source.replace(/mc\^2|a \+ b/, "longer");
const back = (note: Note) => erase(note, false);
const forward = (note: Note) => erase(note, true);
const written = (note: Note) => write(note, WORD);
const WRITING: Record<string, Way> = {
  letters: { act: ({ page }) => page.keyboard.type(WORD), afterwards: written },
  "text without a key": { act: ({ page }) => page.keyboard.insertText(WORD), afterwards: written },
  "two keys for one letter": { act: (editor) => compose(editor, "´", "é"), afterwards: (note) => write(note, "é"), only: "chromium" },
  "a composed word": {
    act: (editor) => compose(editor, "に", "にほ", "日本"),
    afterwards: (note) => write(note, "日本"),
    only: "chromium",
  },
  Enter: { act: ({ press }) => press("Enter"), afterwards: (note) => enter(note) },
};
const enter = (note: Note): Note => {
  const beside = isAbove(note) || note.marked !== null || note.blocks.some(([, to]) => to === note.at);
  return beside ? write(note, "") : write(note, "\n");
};
const DELETING: Record<string, Way> = {
  Backspace: { act: ({ press }) => press("Backspace"), afterwards: back },
  "Backspace twice": { act: ({ press }) => press("Backspace", "Backspace"), afterwards: times(2, back) },
  "Backspace held": { act: ({ hold }) => hold("Backspace"), afterwards: held(false) },
  Delete: { act: ({ press }) => press("Delete"), afterwards: forward },
  "Delete twice": { act: ({ press }) => press("Delete", "Delete"), afterwards: times(2, forward) },
  "Delete held": { act: ({ hold }) => hold("Delete"), afterwards: held(true) },
  "the browser deletes": { act: ({ command }) => command("delete"), afterwards: back, native: true, command: true },
  "the browser deletes twice": { act: ({ command }) => command("delete", 2), afterwards: times(2, back), native: true, command: true },
  "the browser deletes forward": { act: ({ command }) => command("forwardDelete"), afterwards: forward, native: true, command: true },
  "a key without a name": { act: (editor) => namelessKey(editor, "deleteBackward", 1), afterwards: back, only: "chromium", native: true },
  "a key without a name twice": {
    act: (editor) => namelessKey(editor, "deleteBackward", 2),
    afterwards: times(2, back),
    only: "chromium",
    native: true,
  },
};
const WAYS: Record<string, Way> = {
  ...WRITING,
  ...DELETING,
  cut: { act: ({ press }) => press("ControlOrMeta+x"), afterwards: cut },
  paste: { act: ({ clipboard }) => clipboard("paste", WORD), afterwards: written },
  "paste without text": {
    act: ({ clipboard }) => clipboard("paste", ""),
    afterwards: (note) => note,
  },
  "the menu of the first block": {
    act: async (editor) => {
      const { note } = await read(editor);
      if (note.blocks.length === 0) return;
      const [from, to] = note.blocks[0]!;
      await editor.page.evaluate(([from, to, insert]) => window.noteHarness.blockWrites(from, to, insert), [
        from,
        to,
        changed(sourceOf(note, [from, to])),
      ] as const);
      await editor.settle();
    },
    // It counts as no press and no text: the same block is there with its new source, marked as before.
    afterwards: (note) => {
      if (note.blocks.length === 0) return note;
      const [from, to] = note.blocks[0]!;
      const source = changed(sourceOf(note, [from, to]));
      const by = source.length - (to - from);
      const shift = (at: number) => (at >= to ? at + by : at);
      return {
        ...note,
        text: note.text.slice(0, from) + source + note.text.slice(to),
        at: shift(note.at),
        blocks: note.blocks.map(([start, end]) => [start === from ? from : shift(start), shift(end)] as const),
      };
    },
  },
  drop: { act: ({ clipboard }) => clipboard("drop", WORD), afterwards: null },
  "undo and redo": {
    act: async (editor) => {
      const { note: before } = await read(editor);
      await editor.page.keyboard.type(WORD);
      const text = await editor.page.evaluate(() => window.noteHarness.editorText());
      expect(await editor.history("undo", before.text)).toBe(before.text);
      const { note } = await read(editor);
      expect([note.marked, note.at]).toEqual([before.marked, before.at]);
      expect(await editor.history("redo", text)).toBe(text);
    },
    afterwards: written,
  },
  ArrowUp: { act: ({ press }) => press("ArrowUp"), afterwards: null },
  ArrowDown: { act: ({ press }) => press("ArrowDown"), afterwards: null },
  ArrowLeft: { act: ({ press }) => press("ArrowLeft"), afterwards: null },
  ArrowRight: { act: ({ press }) => press("ArrowRight"), afterwards: null },
  Home: { act: ({ press }) => press("Home"), afterwards: null },
  End: { act: ({ press }) => press("End"), afterwards: null },
};

/** A key in a list, a quote or a heading does more than write and delete a character. */
const plain = ({ text, at, marked }: Note) =>
  marked !== null || !/^([ \t]*[->]|[ \t]+|#)/.test(text.slice(at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0).split("\n")[0]!);
const sourceOf = (note: Note, [from, to]: readonly [number, number]) => note.text.slice(from, to);

const check = async (editor: Editor, before: Note, name: string, { afterwards }: Way) => {
  const { note, selected, open, cell, framed } = await read(editor);
  // What shows a frame is marked and selected whole, and no caret is at a hidden source.
  expect(framed).toBe(note.marked === null ? 0 : 1);
  if (note.marked !== null) expect(selected).toBe(sourceOf(note, note.blocks[note.marked]!));
  else {
    expect(selected).toBe(name === "drop" ? WORD : "");
    if (!isAbove(note) && !note.folded) expect(note.blocks.filter(([from, to]) => from <= note.at && note.at <= to)).toEqual([]);
  }
  // What a person writes on until it is a block stays source, so only a block that was there can be opened by mistake.
  if (before.blocks.length > 0) expect(open).toEqual([]);
  if (afterwards) expect(cell).toBeNull();
  const wanted = afterwards?.(before);
  const exact = wanted && (plain(before) || wanted === before) && plain(wanted);
  // The empty place that the browser needs beside a block is only on the screen: it is in no text, and nobody
  // sees a caret in it.
  const { texts, caret } = await editor.page.evaluate(() => window.noteHarness.shared());
  expect(texts).toEqual([note.text, note.text, note.text]);
  if (cell === null) expect(caret).toBe(note.at);
  if (exact) {
    // A word that joins a line with nothing but spaces may take them along.
    expect(note.text.replace(/ $/gm, "")).toBe(wanted.text.replace(/ $/gm, ""));
    if (name !== "undo and redo")
      expect([note.marked, note.at]).toEqual([wanted.marked, wanted.at + note.text.length - wanted.text.length]);
  }
  if (name === "drop") {
    expect(note.text.split(WORD).length).toBe(2);
    expect([`\n${WORD}`, `${WORD}\n`, WORD].map((added) => note.text.replace(added, ""))).toContain(before.text);
  }
  if (!afterwards && name !== "drop") expect(note.text).toBe(before.text);
  // A block goes only when its frame was there and a new press said so.
  const kept = exact ? wanted.blocks : before.blocks.filter((_block, index) => index !== before.marked);
  for (const block of kept) expect(note.text).toContain(sourceOf(exact ? wanted : before, block));
  expect(note.blocks.length).toBeGreaterThanOrEqual(kept.length);
  if (!afterwards) await checkMove(editor, name, before);
};

/**
 * Two presses of an arrow never end where one did, except at an end of the note. Home and End stay on a marked block, but
 * Home goes above the first one. And no key leads beside a table, where the caret is a tall line and letters go below it.
 */
const checkMove = async (editor: Editor, key: string, start: Note) => {
  const where = async () => {
    const { note, cell } = await read(editor);
    const table = note.text.indexOf(TABLE);
    if (table >= 0 && cell === null) expect(note.at < table || note.at > table + TABLE.length, "no caret beside a table").toBe(true);
    return { note, place: JSON.stringify([note.at, note.marked, cell]) };
  };
  if (key === "Home" || key === "End") {
    const { note } = await where();
    const goesAbove = key === "Home" && start.marked === 0 && start.blocks[0]![0] === 0;
    if (goesAbove) expect(isAbove(note)).toBe(true);
    else if (start.marked !== null) expect([note.at, note.marked]).toEqual([start.at, start.marked]);
  }
  if (!key.startsWith("Arrow")) return;
  const down = key === "ArrowDown" || key === "ArrowRight";
  const vertical = key === "ArrowDown" || key === "ArrowUp";
  const isEnd = ({ text, at, blocks, marked }: Note) => {
    if (marked !== null) return down && blocks[marked]![1] === text.length;
    if (vertical) return down ? !text.includes("\n", at) : text.lastIndexOf("\n", at - 1) < 0 || at === 0;
    return at === (down ? text.length : 0);
  };
  let last = { note: start, place: JSON.stringify([start.at, start.marked, null]) };
  for (let press = 0; press < 3; press++) {
    const now = await where();
    if (!isEnd(last.note)) expect(now.place, `press ${press + 1}`).not.toBe(last.place);
    expect(now.note.text).toBe(start.text);
    last = now;
    await editor.press(key);
  }
};

const runWays = async (page: Page, { note, starts, reach, folded }: State, ways: Record<string, Way>, phone: boolean) => {
  const tools = editor(page);
  const failures: string[] = [];
  for (const [name, way] of Object.entries(ways)) {
    if (way.only && way.only !== browserName) continue;
    try {
      await page.evaluate((note) => {
        window.noteHarness.reset(note);
        return window.noteHarness.settle();
      }, note);
      await reach(tools, note);
      const { note: before } = await read(tools);
      expect(isAbove(before) ? "above" : before.marked !== null ? "marked" : "caret").toBe(
        starts === "marked" && before.blocks.length === 0 ? "caret" : starts,
      );
      await way.act(tools);
      if (name === "letters" || name === "text without a key") await tools.settle();
      // On a computer the browser itself deletes nothing behind the dots of a folded section, and Chromium nothing forward
      // from a block to a table.
      const toTable = browserName === "chromium" && note === TABLE_BELOW && name === "the browser deletes forward";
      const idle = folded ? way.native && !phone : toTable;
      await check(tools, before, name, idle ? { ...way, afterwards: null } : way);
      const copy = await page.evaluate(() => [window.noteHarness.copyAll(), window.noteHarness.editorText()]);
      expect(copy[0], "a copy of all of it").toBe(copy[1]!);
      expect(await tools.history("undo", before.text), "undo leads back").toBe(before.text);
      // What the browser has done on its own is gone from the page, too.
      const { open, built } = await page.evaluate(() => window.noteHarness.besideNew());
      // A long note is only drawn where it is on the screen.
      const lines = (entries: string[]) =>
        entries.filter((entry) => !["Loading", "cm-lintRange", "cm-gap"].some((part) => entry.includes(part)));
      if (lines(open).length === open.length && lines(built).length === built.length) expect(open).toEqual(built);
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  expect(failures.join("\n\n")).toBe("");
};

const drawings = drawingsOf(Object.values(DRAWN_BLOCKS).join("\n\n"));
const PHONE = "Mozilla/5.0 (Linux; Android 15; Phone) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const VIEWS: Record<string, () => Promise<Page>> = {
  "on a computer": () => openNote(browser, server.url, "# Title", "Title", { width: 1280, height: 900 }, { drawings }),
  // The editor talks to the browser in another way there.
  ...(browserName === "chromium" && {
    "on Android": () =>
      openNote(
        browser,
        server.url,
        "# Title",
        "Title",
        { width: 390, height: 800 },
        {
          drawings,
          device: { userAgent: PHONE, hasTouch: true, isMobile: true },
        },
      ),
  }),
};

describe.each(Object.entries(VIEWS))("%s", (view, open) => {
  let page: Page;
  let errors: string[];
  beforeAll(async () => {
    page = await open();
    errors = pageErrors(page);
  }, 60_000);
  afterAll(() => page?.close());
  const ways =
    view === "on Android"
      ? // There the text is not in the page for the browser, so its command finds nothing to delete.
        Object.fromEntries(Object.entries({ ...WRITING, ...DELETING }).filter(([, way]) => !way.command))
      : WAYS;
  test.each(Object.entries(STATES))(
    "every way to write, delete and move, %s",
    async (_name, state) => {
      await runWays(page, state, ways, view === "on Android");
      expect(errors).toEqual([]);
    },
    120_000,
  );
});
