/**
 * Nothing moves when a person clicks into a block, and the block stays drawn (#6944). One rule draws contents, lists of
 * notes, charts, maps, data blocks, formulas on lines of their own and diagrams (`drawn-blocks.ts` in `@k2b/editor`).
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { fictionalMap } from "../../../../lib/map.test-fixture";
import type { NoteBlockKind } from "../../../lib/editor/note-blocks";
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

/** The blocks this rule draws, each on its own. */
const BLOCKS = {
  ...directives,
  map: `:::map\n${JSON.stringify(fictionalMap())}\n:::`,
  data: KIND_SAMPLES.data,
  formula: "$$\nE = mc^2\n$$",
  diagram: KIND_SAMPLES.mermaid,
};

/** Every kind of the fixture, and the two blocks of this rule that it has only as part of another kind or not at all. */
const SAMPLES: Record<string, string> = { ...KIND_SAMPLES, map: BLOCKS.map, formula: BLOCKS.formula };
/** Kinds that hold still. */
const STILL: readonly NoteBlockKind[] = ["preview", "data", "mermaid"];
/** Kinds that still follow the caret, and by how many pixels a click moves them today, at 1440 and at 390 px. */
const MOVES: Partial<Record<NoteBlockKind, readonly [wide: number, narrow: number]>> = {
  markup: [12, 12],
  notice: [17, 17],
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

/** Where the blocks between two lines of the note stand, and how far it is scrolled. */
const measure = (page: Page, kind: string) =>
  page.evaluate(
    ([first, last]) => {
      const children = [...document.querySelector(".cm-content")!.children];
      const at = (text: string) => children.findIndex((child) => child.textContent === text);
      const box = (index: number) => children[index]!.getBoundingClientRect();
      const [start, end] = [at(first), at(last)];
      return {
        height: box(end).top - box(start).top,
        width: Math.max(...children.slice(start, end).map((child) => child.scrollWidth)),
        scroll: document.querySelector(".k2b-scroll-area")!.scrollTop,
        blocks: end - start - 1,
      };
    },
    [begins(kind), ends(kind)] as const,
  );

for (const [index, width] of [1440, 390].entries())
  test(`a click into or beside a block of every kind moves nothing at ${width} px`, async () => {
    expect([...STILL, ...Object.keys(MOVES)].sort(), "every kind stands in one of the two lists").toEqual(Object.keys(KIND_SAMPLES).sort());
    const drawings = drawingsOf(kindsNote);
    const kinds = Object.keys(SAMPLES);
    const moved: Record<string, number> = {};
    const walk = async (mine: string[]) => {
      const page = await openNote(browser, server.url, kindsNote, "Before 1.", { width, height: 1000 }, { drawings });
      const errors = pageErrors(page);
      // The buttons of a diagram fade in and out under the pointer.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/app/**", (route) => route.abort());
      for (const kind of mine) {
        moved[kind] = 0;
        const rest = async () => {
          await page.evaluate((text) => {
            window.noteHarness.placeCaret(text, 0);
            window.noteHarness.showText(text);
          }, begins(kind));
          await page.locator(".cm-line", { hasText: ends(kind) }).waitFor();
          await settled(page);
        };
        await rest();
        const { blocks } = await measure(page, kind);
        for (let block = 1; block <= blocks; block++)
          for (const place of ["left", "middle", "right"] as const) {
            await rest();
            const spot = await page.evaluate(
              ([first, block, place]) => {
                const children = [...document.querySelector(".cm-content")!.children];
                const element = children[children.findIndex((child) => child.textContent === first) + block]!;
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
              [begins(kind), block, place] as const,
            );
            if (!spot) continue;
            const before = await measure(page, kind);
            await page.mouse.click(spot.x, spot.y);
            await settled(page);
            expect(await page.locator("dialog[open]").count(), `a click into ${kind}, block ${block}, ${place}, opens a dialog`).toBe(0);
            const after = await measure(page, kind);
            const most = Math.max(...(["height", "width", "scroll"] as const).map((side) => Math.abs(after[side] - before[side])));
            moved[kind] = Math.max(moved[kind]!, Math.round(most * 10) / 10);
          }
      }
      expect(errors).toEqual([]);
      await page.close();
    };
    await Promise.all([0, 1, 2, 3].map((part) => walk(kinds.filter((_, at) => at % 4 === part))));
    console.info(`moved at ${width} px in ${browserName}: ${JSON.stringify(moved)}`);
    const allowed = new Map(Object.entries(MOVES));
    for (const kind of kinds) expect(moved[kind], `${kind} moved`).toBeLessThanOrEqual(allowed.get(kind)?.[index] ?? 1);
  }, 120_000);

const editor = (page: Page) => ({
  text: () => page.evaluate(() => window.noteHarness.editorText()),
  caret: (text: string, offset = 0) =>
    page.evaluate(([text, offset]) => window.noteHarness.placeCaret(text, offset), [text, offset] as const),
  settle: () => page.evaluate(() => window.noteHarness.settle()),
  marked: () => page.locator(".cm-drawn-block--marked").count(),
  drawn: () => page.locator(".cm-drawn-block").count(),
  /** The words around the caret. */
  at: () =>
    page.evaluate(() => {
      const selection = getSelection()!;
      return selection.anchorNode?.textContent ?? "";
    }),
});

test.each(Object.entries(BLOCKS))(
  "the keys reach a %s block, its buttons and its source, and never lose it",
  async (_kind, source) => {
    const note = `# Title\n\nAbove\n${source}\nBelow\n\nThe end.`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 }, { drawings: drawingsOf(note) });
    const errors = pageErrors(page);
    const { text, caret, marked, drawn, settle } = editor(page);
    const type = async (word: string, at: string) => {
      await page.keyboard.type(word);
      await settle();
      expect(await text(), `typing after ${at}`).toContain(word);
    };
    const back = async () => {
      for (let step = 0; step < 8 && (await text()) !== note; step++) await page.evaluate(() => window.noteHarness.undo());
      await settle();
      expect(await text()).toBe(note);
    };
    try {
      // The editor empties what a screen reader reads after a moment.
      await page.evaluate(() => {
        const said: string[] = [];
        Reflect.set(window, "said", said);
        const element = document.querySelector(".cm-announced")!;
        new MutationObserver(() => said.push(element.textContent!)).observe(element, { childList: true });
      });
      // Down onto it, down past it, and up again.
      await caret("Above", 5);
      await page.keyboard.press("ArrowDown");
      expect(await marked()).toBe(1);
      const name = await page.locator(".cm-drawn-block").getAttribute("aria-label");
      expect(await page.evaluate(() => Reflect.get(window, "said"))).toContain(name!);
      await page.keyboard.press("ArrowDown");
      expect(await marked()).toBe(0);
      await type("x1", "leaving it downwards");
      expect(await text()).toBe(note.replace("Below", "Belowx1"));
      await back();
      await caret("Below", 0);
      await page.keyboard.press("ArrowUp");
      expect(await marked()).toBe(1);
      await page.keyboard.press("ArrowUp");
      expect(await marked()).toBe(0);
      await type("x2", "leaving it upwards");
      expect((await text()).split("\n")[2]).toContain("x2");
      await back();
      await caret("Above", 5);
      await page.keyboard.press("ArrowRight");
      expect(await marked()).toBe(1);
      await page.keyboard.press("ArrowRight");
      await type("x3", "leaving it to the right");
      expect(await text()).toBe(note.replace("Below", "x3Below"));
      await back();

      // Its buttons, and Escape back to the text.
      await caret("Above", 5);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Show source");
      await page.keyboard.press("Escape");
      expect(await marked()).toBe(0);
      await type("x4", "Escape");
      expect(await text()).toBe(note.replace("Below", "x4Below"));
      await back();

      // Two presses delete it, and one undo brings it back.
      for (const [key, word, offset] of [
        ["Backspace", "Below", 0],
        ["Delete", "Above", 5],
      ] as const) {
        await caret(word, offset);
        await page.keyboard.press(key);
        expect(await text()).toBe(note);
        expect(await marked()).toBe(1);
        await page.keyboard.press(key);
        expect(await text()).toBe(note.replace(source, ""));
        await page.evaluate(() => window.noteHarness.undo());
        expect(await text()).toBe(note);
        expect(await drawn()).toBe(1);
      }

      // Letters on the block go below it.
      await caret("Above", 5);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.type("(new) words");
      expect(await text()).toContain(`${source}\n(new) words\nBelow`);
      expect(await drawn()).toBe(1);
      await back();

      // Its source by the button and by keys.
      await caret("Above", 5);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      expect(await drawn()).toBe(0);
      await settle();
      await page.keyboard.press("Escape");
      expect(await drawn()).toBe(1);
      await type("x5", "closing the source");
      expect(await text()).toBe(note.replace("Below", "x5Below"));
      await back();
      await page.locator(".cm-drawn-block__toggle button").click();
      expect(await drawn()).toBe(0);
      await page.locator(".cm-line", { hasText: "The end." }).click();
      await settle();
      expect(await drawn()).toBe(0);
      await page.locator(".cm-block-source-toggle button").click();
      expect(await drawn()).toBe(1);

      // Nobody can write: the button works, and an open source stays open.
      await page.evaluate(() => window.noteHarness.setReadOnly(true));
      await page.locator(".cm-drawn-block").click({ position: { x: 8, y: 8 } });
      expect(await marked()).toBe(0);
      await page.locator(".cm-drawn-block__toggle button").click();
      expect(await drawn()).toBe(0);
      await page.evaluate(() => window.noteHarness.setReadOnly(false));
      expect(await drawn()).toBe(0);
      await page.evaluate(() => window.noteHarness.setReadOnly(true));
      await page.locator(".cm-block-source-toggle button").click();
      expect(await drawn()).toBe(1);
      expect(await text()).toBe(note);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

test("a block keeps its element while others write above it, and its room before it is drawn", async () => {
  const blocks = Object.entries(BLOCKS);
  const note = `# Title\n\nAbove\n\n${blocks.map(([kind, source]) => `${begins(kind)}\n\n${source}\n\n${ends(kind)}`).join("\n\n")}`;
  const drawings = drawingsOf(note);
  const viewport = { width: 1440, height: 3200 };
  const [page, waiting] = await Promise.all([
    openNote(browser, server.url, note, "Title", viewport, { drawings }),
    openNote(browser, server.url, note, "Title", viewport, { drawings, wait: true }),
  ]);
  try {
    await page.evaluate(() => {
      for (const element of document.querySelectorAll(".cm-drawn-block")) Reflect.set(element, "first", true);
      window.noteHarness.peerType("Above", " somebody writes\n\nand goes on");
    });
    await page.keyboard.press("Escape");
    // The previews of the new text arrive after a pause.
    await page.waitForTimeout(700);
    await settled(page);
    await settled(waiting);
    expect(
      await page.evaluate(() => [...document.querySelectorAll(".cm-drawn-block")].map((element) => Reflect.get(element, "first") === true)),
    ).toEqual(blocks.map(() => true));
    for (const kind of ["chart", "map", "data", "formula", "diagram"]) {
      const [drawn, before] = [await measure(page, kind), await measure(waiting, kind)];
      expect(Math.abs(drawn.height - before.height), `${kind} grows when it is drawn`).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(() => window.noteHarness.blockDrift())).toEqual([]);
  } finally {
    await Promise.all([page.close(), waiting.close()]);
  }
}, 60_000);

// Only Chromium lets a test write with an input method.
test.if(browserName === "chromium")(
  "an input method writes below a marked block and beside a block, and never into its source",
  async () => {
    const source = BLOCKS.formula;
    const note = `# Title\n\nAbove\n${source}\nBelow`;
    const page = await openNote(browser, server.url, note, "Title", { width: 1440, height: 1000 });
    const errors = pageErrors(page);
    const { text, caret, marked, drawn, settle } = editor(page);
    const input = await page.context().newCDPSession(page);
    const compose = async (...steps: string[]) => {
      for (const text of steps) {
        await input.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await settle();
      }
      await input.send("Input.insertText", { text: steps.at(-1)! });
      await settle();
    };
    try {
      await caret("Above", 5);
      await page.keyboard.press("ArrowDown");
      expect(await marked()).toBe(1);
      await compose("に", "にほ", "日本");
      expect(await text()).toBe(`# Title\n\nAbove\n${source}\n日本\nBelow`);
      expect(await drawn()).toBe(1);
      await caret("Below", 0);
      await compose("ご", "語");
      expect(await text()).toBe(`# Title\n\nAbove\n${source}\n日本\n語Below`);
      await caret("Above", 5);
      await compose("に", "日");
      expect(await text()).toBe(`# Title\n\nAbove日\n${source}\n日本\n語Below`);
      expect(await drawn()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);
