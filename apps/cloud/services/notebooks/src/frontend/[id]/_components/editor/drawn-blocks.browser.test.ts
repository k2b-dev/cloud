/**
 * Nothing moves when a person clicks into or beside a block that is drawn in place of its source (#6944): contents, lists
 * of notes, charts, maps, data blocks, formulas on lines of their own and diagrams (`drawn-blocks.ts` in `@k2b/editor`).
 * A click and the arrow keys leave the caret in the text, and the button `</>` shows the source.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, devices, type Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { NoteBlockKind } from "../../../lib/editor/note-blocks";
import { DRAWN_BLOCKS, drawingsOf, KIND_SAMPLES, NOTICES } from "./every-kind.fixture";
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

/**
 * Every kind of the fixture, notices in the form of a quote, and the two blocks of this rule that it has only as part of
 * another kind or not at all.
 */
const SAMPLES: Record<string, string> = {
  ...KIND_SAMPLES,
  noticeQuote: NOTICES.quote,
  map: DRAWN_BLOCKS.map,
  formula: DRAWN_BLOCKS.formula,
};
/** Kinds that hold still. */
const STILL: readonly NoteBlockKind[] = ["preview", "data", "mermaid", "signs"];
/** Kinds that still follow the caret, and by how many pixels a click moves them today, at 1440 and at 390 px. */
const MOVES: Partial<Record<NoteBlockKind | "noticeQuote", readonly [wide: number, narrow: number]>> = {
  markup: [12, 12],
  notice: [17, 17],
  // Both notices at once, for a click between them: a quote has no closing line, so its source is lower than the box.
  noticeQuote: [78, 78],
  image: [168, 168],
  link: [1, 26],
  anchor: [1, 1],
  highlight: [1, 1],
  subSup: [1, 1],
  ligature: [1, 1],
  math: [1, 1],
  tag: [1, 1],
  table: [1, 1],
  list: [1, 1],
  section: [1, 1],
  code: [1, 1],
};

const paragraphs = (count: number, name: string) => Array.from({ length: count }, (_, index) => `${name} ${index + 1}.`).join("\n\n");
const begins = (kind: string) => `Kind ${kind} begins.`;
const ends = (kind: string) => `Kind ${kind} ends.`;
const kindsNote = [
  "# Every kind",
  paragraphs(20, "Before"),
  ...Object.entries(SAMPLES).map(([kind, sample]) => {
    const text = kind === "anchor" ? `${sample}\n- One\n- Two` : sample;
    return `${begins(kind)}\n\n${text}\n\n${ends(kind)}`;
  }),
  paragraphs(40, "After"),
].join("\n\n");

/** Where the blocks between two lines of the note stand once it holds still, and how far it is scrolled. */
const measure = async (page: Page, kind: string) => {
  await settled(page);
  return page.evaluate(
    ([first, last]) => {
      const children = [...document.querySelector(".cm-content")!.children];
      const at = (text: string) => children.findIndex((child) => child.textContent === text);
      const box = (index: number) => children[index]!.getBoundingClientRect();
      const [start, end] = [at(first), at(last)];
      return {
        height: box(end).top - box(start).top,
        width: Math.max(...children.slice(start, end).map((child) => child.scrollWidth)),
        scroll: document.querySelector(".k2b-scroll-area")!.scrollTop,
        // Where the words of each line begin: a sign that came in would move them to the side.
        words: children.slice(start, end).map((child) => {
          const text = document.createTreeWalker(child, NodeFilter.SHOW_TEXT).nextNode();
          if (!text) return 0;
          const range = new Range();
          range.selectNodeContents(text);
          return range.getBoundingClientRect().left;
        }),
        blocks: end - start - 1,
        dialogs: document.querySelectorAll("dialog[open]").length,
      };
    },
    [begins(kind), ends(kind)] as const,
  );
};
/** Puts the caret above the blocks of a kind and tells where to press on one of them, unless something there takes the press. */
const spotOn = (page: Page, kind: string, block: number, place: "left" | "middle" | "right") =>
  page.evaluate(
    async ([first, last, block, place]) => {
      window.noteHarness.placeCaret(first, 0);
      window.noteHarness.showText(first);
      const line = (text: string) => [...document.querySelectorAll(".cm-content > *")].find((child) => child.textContent === text);
      do await window.noteHarness.settle();
      while (!line(first) || !line(last));
      const children = [...document.querySelector(".cm-content")!.children];
      const element = children[children.indexOf(line(first)!) + block]!;
      const box = element.getBoundingClientRect();
      const x = place === "left" ? box.left + 4 : place === "right" ? box.right - 3 : box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const target = document.elementFromPoint(x, y);
      // A link leaves the note, a picture opens its large view and a button does its own work.
      return target?.closest("a, button, input, [data-tag], .cm-tag-pill, .cm-image-widget, .cm-link-widget, .k2b-reference") ||
        !element.contains(target)
        ? null
        : { x, y };
    },
    [begins(kind), ends(kind), block, place] as const,
  );

for (const [index, width] of [1440, 390].entries())
  test(`a click into or beside a block of every kind moves nothing at ${width} px`, async () => {
    expect([...STILL, ...Object.keys(MOVES)].sort(), "every kind stands in one of the two lists").toEqual(
      [...Object.keys(KIND_SAMPLES), "noticeQuote"].sort(),
    );
    const drawings = drawingsOf(kindsNote);
    const kinds = Object.keys(SAMPLES);
    const moved: Record<string, number> = {};
    // The drawn blocks take the longest, so they go first.
    const queue = kinds.toSorted((a, b) => Number(a in MOVES) - Number(b in MOVES));
    const walk = async () => {
      const page = await openNote(browser, server.url, kindsNote, "Before 1.", { width, height: 1000 }, { drawings });
      const errors = pageErrors(page);
      // The buttons of a diagram fade in and out under the pointer.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/app/**", (route) => route.abort());
      await settled(page);
      for (let kind = queue.shift(); kind; kind = queue.shift()) {
        moved[kind] = 0;
        await spotOn(page, kind, 1, "left");
        const { blocks } = await measure(page, kind);
        // The kinds that still move only have to keep to their limit, and a press in the middle of a block moves it most.
        const places = kind in MOVES ? (["middle"] as const) : (["left", "middle", "right"] as const);
        for (let block = 1; block <= blocks; block++)
          for (const place of places) {
            const spot = await spotOn(page, kind, block, place);
            if (!spot) continue;
            const before = await measure(page, kind);
            await page.mouse.click(spot.x, spot.y);
            const after = await measure(page, kind);
            expect(after.dialogs, `a click into ${kind}, block ${block}, ${place}, opens a dialog`).toBe(0);
            const most = Math.max(
              ...(["height", "width", "scroll"] as const).map((side) => Math.abs(after[side] - before[side])),
              ...(kind === "signs" ? before.words.map((left, index) => Math.abs(left - after.words[index]!)) : []),
            );
            moved[kind] = Math.max(moved[kind]!, Math.round(most * 10) / 10);
          }
      }
      expect(errors).toEqual([]);
      await page.close();
    };
    await Promise.all([walk(), walk(), walk(), walk()]);
    console.info(`moved at ${width} px in ${browserName}: ${JSON.stringify(moved)}`);
    const allowed = new Map(Object.entries(MOVES));
    for (const kind of kinds) expect(moved[kind], `${kind} moved`).toBeLessThanOrEqual(allowed.get(kind)?.[index] ?? 1);
  }, 120_000);

const WIDE = { width: 1440, height: 1000 };
const open = (note: string, options: Parameters<typeof openNote>[5] = {}) =>
  openNote(browser, server.url, note, "Title", WIDE, { drawings: drawingsOf(note), ...options });

/** Where the caret stands, as the text in front of it on its line and behind it, and what else a click or a key can change. */
const at = (page: Page) =>
  page.evaluate(async () => {
    await window.noteHarness.settle();
    const text = window.noteHarness.editorText();
    const { head, anchor, drawn } = window.noteHarness.blocks();
    return {
      caret: `${text.slice(text.lastIndexOf("\n", head - 1) + 1, head)}|${text.slice(head).split("\n")[0]}`,
      selected: text.slice(Math.min(anchor, head), Math.max(anchor, head)),
      drawn: drawn.length,
      focus: document.activeElement === document.querySelector(".cm-content"),
      scroll: document.querySelector(".k2b-scroll-area")!.scrollTop,
    };
  });
const caret = (page: Page, text: string, offset = 0) =>
  page.evaluate(([text, offset]) => window.noteHarness.placeCaret(text, offset), [text, offset] as const);
const block = (page: Page) => page.locator(":is(.cm-katex-block, .cm-data-block-widget, .cm-mermaid-widget, .cm-query-block-widget)");
const showSource = (page: Page) => block(page).getByRole("button", { name: "Show source" });

/** Tries each entry in a page of its own, four at a time. */
const each = <Value>(entries: Record<string, Value>, attempt: (value: Value) => Promise<void>) => {
  const list = Object.entries(entries);
  const lane = async () => {
    for (let entry = list.shift(); entry; entry = list.shift())
      await attempt(entry[1]).catch((cause: Error) => {
        throw new Error(`${entry![0]}: ${cause.message}`, { cause });
      });
  };
  return Promise.all([lane(), lane(), lane(), lane()]);
};

test(
  "a click on or beside a block of each kind and the arrow keys leave the caret in the text, and its button shows the source",
  () =>
    each(DRAWN_BLOCKS, async (source) => {
      const page = await open(`# Title\n\nAbove\n${source}\nBelow\n\nThe end.`);
      const errors = pageErrors(page);
      try {
        const drawn = { selected: "", drawn: 1, focus: true, scroll: 0 };
        const [above, below] = [
          { ...drawn, caret: "Above|" },
          { ...drawn, caret: "|Below" },
        ];
        await caret(page, "Above", 5);
        const box = (await block(page).boundingBox())!;
        // On its edge, in the margins at both sides of the text, and between it and the lines beside it.
        for (const [x, y] of [
          [box.x + 8, box.y + 3],
          [box.x - 40, box.y + box.height / 2],
          [box.x + box.width + 40, box.y + box.height / 2],
          [box.x + 8, box.y + box.height - 2],
        ] as const) {
          await page.mouse.click(x, y);
          expect(await at(page), `a click at ${x - box.x}, ${y - box.y}`).toEqual(above);
        }
        await page.mouse.dblclick(box.x + 8, box.y + 3);
        expect(await at(page)).toEqual(above);

        for (const [key, reached] of [
          ["ArrowDown", { ...drawn, caret: "Below|" }],
          ["ArrowUp", above],
          ["ArrowRight", below],
          ["ArrowLeft", above],
          ["ControlOrMeta+ArrowRight", undefined],
          ["ControlOrMeta+ArrowLeft", undefined],
        ] as const) {
          await page.keyboard.press(key);
          const now = await at(page);
          if (reached) expect(now, key).toEqual(reached);
          // How far a word goes is up to the platform; it never ends in the block.
          else expect([now.drawn, /^(Above|Below|\|)/.test(now.caret)], `${key} leads to ${now.caret}`).toEqual([1, true]);
        }
        // Three clicks select the line above with its break, up to the block, and a letter replaces no more than that.
        const note = await page.evaluate(() => window.noteHarness.editorText());
        await page.locator(".cm-line", { hasText: "Above" }).click({ clickCount: 3 });
        expect(await at(page)).toMatchObject({ selected: "Above\n", drawn: 1, scroll: 0 });
        await page.keyboard.press("z");
        expect(await page.evaluate(() => window.noteHarness.editorText())).toBe(note.replace("Above\n", "z"));
        await page.evaluate(() => window.noteHarness.undo());

        // By mouse: the source opens with the caret at its start, and closes without moving the text above it.
        const first = source.split("\n")[0]!;
        const line = page.locator(".cm-line", { hasText: first }).first();
        await caret(page, "The end.");
        await showSource(page).click();
        expect(await at(page)).toEqual({ ...drawn, caret: `|${first}`, drawn: 0 });
        // Off the button, which would otherwise fade into its color below the pointer at any moment.
        await page.mouse.move(0, 0);
        await settled(page);
        expect(Math.abs((await line.boundingBox())!.y - box.y), "the source stands where the block stood").toBeLessThanOrEqual(1);
        await page.locator(".cm-block-source-toggle button").click();
        expect(await at(page)).toEqual(below);
        // Also with the caret right beside the block, and before the editor knows that the button took the focus.
        for (const [text, offset] of [
          ["Above", 5],
          ["Below", 0],
        ] as const) {
          await caret(page, text, offset);
          await showSource(page).evaluate((button: HTMLElement) => button.click());
          expect(await at(page)).toEqual({ ...drawn, caret: `|${first}`, drawn: 0 });
          await page.keyboard.press("Escape");
        }
        // By keys: Escape and Tab go to its button, and Escape closes the source.
        await caret(page, "Above", 5);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Enter");
        expect(await at(page)).toEqual({ ...drawn, caret: `|${first}`, drawn: 0 });
        await page.keyboard.press("Escape");
        expect(await at(page)).toEqual(below);
        // Escape on a button of the block leads back to the text.
        await showSource(page).focus();
        await page.keyboard.press("Escape");
        expect(await at(page)).toEqual(below);

        // Without the focus a click does not bring it, so nothing scrolls and no source opens.
        await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        await page.mouse.click(box.x + 8, box.y + 3);
        expect(await at(page)).toMatchObject({ drawn: 1, focus: false, scroll: 0 });

        // A reader opens and closes the source with the same button, by mouse and by keys.
        await page.evaluate(() => window.noteHarness.setReadOnly(true));
        await showSource(page).click();
        expect(await at(page)).toMatchObject({ drawn: 0 });
        await page.keyboard.press("Enter");
        expect(await at(page)).toMatchObject({ drawn: 1 });
        await page.keyboard.press("Enter");
        expect(await at(page)).toMatchObject({ drawn: 0 });
        await page.locator(".cm-block-source-toggle button").click();
        expect(await at(page)).toMatchObject({ drawn: 1 });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }),
  60_000,
);

const { formula, diagram, data, toc } = DRAWN_BLOCKS;
/** A note, where the caret starts, and where each key leads it. A caret in an open source says so with the blocks drawn. */
const WALKS: Record<string, { note: string; from: [text: string, offset: number]; keys: [key: string, caret: string, drawn?: number][] }> =
  {
    "past blocks in a row": {
      note: `# Title\n\nAbove\n${formula}\n${diagram}\n${data}\nBelow`,
      from: ["Above", 2],
      keys: [
        ["ArrowDown", "Be|low"],
        ["ArrowUp", "Ab|ove"],
        ["End", "Above|"],
        ["ArrowRight", "|Below"],
        ["ArrowLeft", "Above|"],
      ],
    },
    "past blocks between empty lines, in the same column": {
      note: `# Title\n\nWords one\n\n${toc}\n\nWords two`,
      from: ["Words one", 6],
      keys: [
        ["ArrowDown", "|"],
        ["ArrowDown", "|"],
        ["ArrowDown", "Words |two"],
        ["ArrowUp", "|"],
        ["ArrowUp", "|"],
        ["ArrowUp", "Words |one"],
      ],
    },
    "at the end of the note, where no text follows": {
      note: `# Title\n\nAbove\n${diagram}\n${formula}`,
      from: ["Above", 5],
      keys: [
        ["ArrowDown", "$$|", 1],
        ["Escape", "Above|", 2],
        ["ArrowRight", "$$|", 1],
        ["ArrowUp", "E =| mc^2", 1],
        ["ArrowUp", "$$|", 1],
        ["ArrowUp", "Ab|ove", 2],
      ],
    },
    "past a block in a list": {
      note: "# Title\n\nCosts $n$\n\n- One\n- An item\n  ```math\n  a + b\n  ```\n- An item too",
      from: ["An item", 7],
      keys: [
        ["ArrowRight", "|- An item too"],
        ["ArrowLeft", "- An item|"],
        ["ArrowDown", "- An item| too"],
        ["ArrowUp", "- An item|"],
        ["ArrowRight", "|- An item too"],
        ["ArrowLeft", "- An item|"],
        ["z", "- An itemz|"],
        ["Backspace", "- An item|"],
        ["Backspace", "- An ite|"],
      ],
    },
    "past a block in a quote": {
      note: "# Title\n\nCosts $n$\n\n> A quote\n> ```math\n> a + b\n> ```\n> More words",
      from: ["A quote", 7],
      keys: [
        ["ArrowRight", "|> More words"],
        ["ArrowLeft", "> A quote|"],
        ["ArrowUp", "|"],
        ["ArrowDown", "> A quote|"],
      ],
    },
  };
test(
  "the arrow keys lead past blocks to the next text that can be seen",
  () =>
    each(WALKS, async ({ note, from, keys }) => {
      const page = await open(note);
      try {
        await caret(page, ...from);
        const { drawn } = await at(page);
        const walked: unknown[] = [];
        for (const [key] of keys) {
          await page.keyboard.press(key);
          const now = await at(page);
          walked.push([key, now.caret, now.drawn]);
        }
        expect(walked).toEqual(keys.map(([key, caret, open]) => [key, caret, open ?? drawn]));
      } finally {
        await page.close();
      }
    }),
  30_000,
);

test("with Shift the arrow keys select a block whole, or a formula and a data block letter by letter and line by line", async () => {
  const page = await open("# Title");
  try {
    for (const [kind, source] of Object.entries(DRAWN_BLOCKS)) {
      const letters = kind === "formula" || kind === "data";
      const lines = source.split("\n");
      for (const [text, offset, key, ...selected] of [
        ["Above", 5, "ArrowRight", "\n", `\n${letters ? source[0] : source}`, `\n${letters ? source.slice(0, 2) : `${source}\n`}`],
        ["Below", 0, "ArrowLeft", "\n", `${letters ? source.at(-1) : source}\n`, `${letters ? source.slice(-2) : `\n${source}`}\n`],
        ["Above", 0, "ArrowDown", `Above\n${letters ? "" : `${source}\n`}`],
        ["Below", 0, "ArrowUp", letters ? `${lines.at(-1)}\n` : `Above\n${source}\n`],
      ] as const) {
        await page.evaluate((note) => window.noteHarness.reset(note), `# Title\n\nAbove\n${source}\nBelow`);
        await caret(page, text, offset);
        const seen: string[] = [];
        for (const _ of selected) {
          await page.keyboard.press(`Shift+${key}`);
          seen.push(
            await page.evaluate(() => {
              const { anchor, head } = window.noteHarness.blocks();
              return window.noteHarness.editorText().slice(Math.min(anchor, head), Math.max(anchor, head));
            }),
          );
        }
        expect(seen, `${kind}: Shift+${key}`).toEqual(selected);
      }
    }
    // With Alt they go by the parts of the source, which are the same when nothing is drawn.
    const walks: Record<string, number[]>[] = [];
    for (const rich of [true, false]) {
      await page.evaluate((rich) => window.noteHarness.setRich(rich), rich);
      const walk: Record<string, number[]> = {};
      for (const [kind, source] of Object.entries(DRAWN_BLOCKS))
        for (const [text, offset, key] of [
          ["Above", 5, "ArrowRight"],
          ["Below", 0, "ArrowLeft"],
        ] as const) {
          await page.evaluate((note) => window.noteHarness.reset(note), `# Title\n\nAbove\n${source}\nBelow`);
          await caret(page, text, offset);
          const heads: number[] = [];
          for (let press = 0; press < 3; press++) {
            await page.keyboard.press(`Alt+Shift+${key}`);
            heads.push(await page.evaluate(() => window.noteHarness.blocks().head));
          }
          walk[`${kind}: ${key}`] = heads;
        }
      walks.push(walk);
    }
    expect(walks[0]).toEqual(walks[1]!);
  } finally {
    await page.close();
  }
}, 30_000);

test("Escape and Tab lead from the line beside a block to its button, and from any other line out of the text", async () => {
  const words = "Words with [a link](https://example.com) and #tag.";
  const page = await open(`# Title\n\n${words}\n\n## One\n\n${formula}\nBetween\n${diagram}\n\n## Two\n\n${words}\n\n${toc}\n\nThe end.`);
  const button = () =>
    page.evaluate(() => {
      const { activeElement } = document;
      const element = activeElement?.closest(".cm-content > *");
      return activeElement?.matches(".cm-source-toggle") ? element?.getAttribute("aria-label") : !!element;
    });
  try {
    for (const [text, key, reached] of [
      ["Between", "Tab", "Diagram"],
      ["Between", "Shift+Tab", "Formula"],
      ["The end.", "Shift+Tab", false],
    ] as const) {
      await caret(page, text, 3);
      const before = await at(page);
      await page.keyboard.press("Escape");
      await page.keyboard.press(key);
      expect(await button(), `${key} from ${text}`).toBe(reached);
      if (!reached) continue;
      // The way back, and once more to the source.
      await page.keyboard.press("Escape");
      expect(await at(page)).toEqual(before);
      await page.keyboard.press("Escape");
      await page.keyboard.press(key);
      await page.keyboard.press("Enter");
      expect(await at(page)).toMatchObject({ drawn: before.drawn - 1, focus: true });
      await page.keyboard.press("Escape");
    }
    // A reader has no caret, and there the line is the one of the last click.
    await page.evaluate(() => window.noteHarness.setReadOnly(true));
    for (const [key, reached] of [
      ["Tab", "Diagram"],
      ["Shift+Tab", "Formula"],
    ] as const) {
      await page.locator(".cm-line", { hasText: "Between" }).click();
      await page.keyboard.press("Escape");
      await page.keyboard.press(key);
      expect(await button(), `${key} of a reader`).toBe(reached);
    }
  } finally {
    await page.close();
  }
}, 15_000);

test("a note of one block alone and a note that begins with one hold nobody", async () => {
  const [alone, begins] = await Promise.all([
    openNote(browser, server.url, formula, "", WIDE, {}),
    openNote(browser, server.url, `${formula}\nBelow`, "Below", WIDE, {}),
  ]);
  try {
    await showSource(alone).click();
    expect(await at(alone)).toMatchObject({ caret: "|$$", drawn: 0, focus: true });
    await alone.keyboard.press("Escape");
    expect(await at(alone)).toMatchObject({ drawn: 1, focus: false });
    expect(await showSource(alone).evaluate((button) => button === document.activeElement)).toBe(true);

    await caret(begins, "Below", 0);
    await begins.keyboard.press("ArrowUp");
    expect(await at(begins)).toMatchObject({ caret: "|$$", drawn: 0 });
    await begins.keyboard.press("Escape");
    expect(await at(begins)).toMatchObject({ caret: "|Below", drawn: 1 });
  } finally {
    await Promise.all([alone.close(), begins.close()]);
  }
}, 15_000);

test("no key reaches what is hidden beside a block: a table, and a folded section", async () => {
  const table = "| a | b |\n| - | - |\n| 1 | 2 |";
  const [page, folded] = await Promise.all([
    open(`# Title\n\nAbove\n${diagram}\n${table}\n\nBelow`),
    open(`# Title\n\n## One\n\nWords\n\n${formula}\n\n## Two\n\nMore`),
  ]);
  try {
    await caret(page, "Above", 5);
    await page.keyboard.press("ArrowDown");
    await page.evaluate(() => window.noteHarness.settle());
    expect(
      await page.evaluate(() => document.activeElement?.matches(".k2b-ste-table[data-active-r='0'][data-active-c='0'] > .k2b-ste-field")),
    ).toBe(true);
    expect((await at(page)).drawn).toBe(1);

    await folded.locator(".cm-line", { hasText: "One" }).locator(".note-section-arrow").click({ force: true });
    await caret(folded, "## Two", 6);
    // The empty line below a folded section shows.
    for (const [key, reached] of [
      ["ArrowUp", "|"],
      ["ArrowUp", "## One|"],
      ["ArrowDown", "|"],
      ["ArrowDown", "## Two|"],
    ] as const) {
      await folded.keyboard.press(key);
      expect((await at(folded)).caret, key).toBe(reached);
    }
  } finally {
    await Promise.all([page.close(), folded.close()]);
  }
}, 15_000);

test("Page Down and Page Up go on past a block", async () => {
  const lines = (name: string) => Array.from({ length: 30 }, (_, index) => `${name} ${index + 1}.`).join("\n");
  const page = await open(`# Title\n\n${lines("Before")}\n${formula}\n${lines("After")}`);
  try {
    await caret(page, "Before 1.");
    for (const [key, end] of [
      ["PageDown", "After 30."],
      ["PageUp", "# Title"],
    ] as const) {
      let presses = 0;
      while (!(await at(page)).caret.replace("|", "").startsWith(end) && presses < 8) {
        await page.keyboard.press(key);
        presses++;
      }
      expect(presses, `presses of ${key}`).toBeLessThan(8);
    }
  } finally {
    await page.close();
  }
}, 20_000);

test("a tap on a block opens no keyboard, and its button shows the source", async () => {
  const { defaultBrowserType: _, viewport, ...device } = devices["iPhone 13"];
  const note = `# Title\n\nAbove\n\n${data}\n\nBelow\n\n${formula}\n\nThe end.`;
  const page = await openNote(browser, server.url, note, "Title", viewport, { drawings: drawingsOf(note), device });
  try {
    for (const target of await block(page).all()) {
      const box = (await target.boundingBox())!;
      await page.touchscreen.tap(box.x + 12, box.y + 4);
      await page.touchscreen.tap(box.x + 12, box.y + box.height - 4);
      expect(await at(page)).toMatchObject({ drawn: 2, focus: false });
    }
    await showSource(page).first().tap();
    expect(await at(page)).toMatchObject({ caret: "|@project", drawn: 1, focus: true });
    await page.locator(".cm-block-source-toggle button").tap();
    expect(await at(page)).toMatchObject({ caret: "|", drawn: 2 });
  } finally {
    await page.close();
  }
}, 15_000);

test("a change in a map replaces its source and nothing else, with the caret right above or below it", async () => {
  const note = `# Title\n\nAbove\n${DRAWN_BLOCKS.map}\nBelow`;
  for (const [text, offset] of [
    ["Above", 5],
    ["Below", 0],
  ] as const) {
    const page = await open(note);
    try {
      await caret(page, text, offset);
      // By script the focus stays in the text, as it does for the first moment after a press.
      await page.getByRole("button", { name: "Map actions" }).evaluate((button: HTMLElement) => button.click());
      await page.getByRole("menuitem", { name: "Remove pin" }).evaluate((item: HTMLElement) => item.click());
      const now = await page.evaluate(() => window.noteHarness.editorText());
      const mapIn = (text: string) => text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      expect(now.replace(mapIn(now), () => mapIn(note))).toBe(note);
      expect(JSON.parse(mapIn(now)).pins).toHaveLength(JSON.parse(mapIn(note)).pins.length - 1);
    } finally {
      await page.close();
    }
  }
}, 20_000);

test("a person drags a zoomed diagram, and presses a link in a block, without moving the caret", async () => {
  const note = `# Title\n\n## A part\n\nAbove\n\n${diagram}\n\n${toc}\n\nBelow`;
  const page = await open(note);
  try {
    await page.locator(".cm-mermaid-widget svg").first().waitFor();
    await caret(page, "Above", 5);
    const viewport = page.locator(".cm-mermaid-widget .k2b-zoom-pan");
    await page.getByRole("button", { name: "Zoom in" }).first().click();
    await settled(page);
    const stage = () => viewport.locator(".k2b-zoom-pan__stage").evaluate((element) => getComputedStyle(element).transform);
    const before = await stage();
    const box = (await viewport.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 20, { steps: 4 });
    await page.mouse.up();
    await settled(page);
    expect(await stage(), "the diagram follows the pointer").not.toBe(before);
    expect(await at(page)).toMatchObject({ caret: "Above|", drawn: 2 });
    // This page has no headings to go to; the block says so when its link gets the click.
    await page.locator(".cm-query-block-widget a").first().click();
    await page.locator(".cm-query-heading-unavailable").waitFor();
    expect(await at(page)).toMatchObject({ caret: "Above|", drawn: 2 });
  } finally {
    await page.close();
  }
}, 20_000);
