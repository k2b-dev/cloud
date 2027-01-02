/**
 * Quotes, headings and tasks as a person uses them in the formatted text (#7804): the caret never stands in a sign that is
 * not shown, the same steps give the same text as in the Markdown view, and a second person does not move the caret away
 * from its letter.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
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

const open = (note: string, width = 1000) => openNote(browser, server.url, note, note.split("\n")[0]!, { width, height: 900 });
/** The line with the caret, which stands as `|` in it, or as two around what is selected. */
const caret = (page: Page) =>
  page.evaluate(async () => {
    await window.noteHarness.settle();
    const text = window.noteHarness.editorText();
    const { anchor, head } = window.noteHarness.blocks();
    const [from, to] = [Math.min(anchor, head), Math.max(anchor, head)];
    const marked =
      from === to ? `${text.slice(0, to)}|${text.slice(to)}` : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
    const end = marked.indexOf("\n", marked.lastIndexOf("|"));
    return marked.slice(marked.lastIndexOf("\n", marked.indexOf("|")) + 1, end < 0 ? undefined : end);
  });
const place = (page: Page, anchor: number, head = anchor) =>
  page.evaluate(
    ([anchor, head]) => {
      window.noteHarness.caret(anchor, head);
      const { anchor: from, head: to } = window.noteHarness.blocks();
      return [from, to] as const;
    },
    [anchor, head] as const,
  );
const text = (page: Page) => page.evaluate(() => window.noteHarness.editorText());

/** A small generator with a fixed seed, so every run does the same. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/** Every shape that a quote has beside other blocks. The first line of each is the title. */
const SHAPES = {
  "a quote": "# Title\n\nAbove\n\n> One line\n> and two\n\nBelow",
  "a quote in a quote": "# Title\n\nAbove\n\n> One\n> > inside\n> > again\n>\n> and out\n\nBelow",
  "a list in a quote": "# Title\n\nAbove\n\n> - One\n> - Two\n>\n> End\n\nBelow",
  "a quote in a list": "# Title\n\nAbove\n\n- > One\n  > and two\n- Next\n\nBelow",
  "a quote right beside text": "# Title\n\nAbove\n> One\n> and two\nstill in it\n\nBelow",
  headings: "# Title\n\nAbove\n\n## Part\n\n### Smaller\nBelow\n\n> #### In a quote\n> words",
};
/** Where the words of each line begin and end, without the signs of its quotes and its heading. */
const places = (note: string) => {
  let from = 0;
  return note.split("\n").map((line, index) => {
    const entry = /^- (?=>)/.exec(line)?.[0].length ?? 0;
    const signs = index === 0 ? 0 : (/^(?: *> ?)*(?:#{1,6} )?/.exec(line.slice(entry))?.[0].length ?? 0);
    const place = { start: from + (signs ? entry + signs : 0), end: from + line.length };
    from += line.length + 1;
    return place;
  });
};
/** Where the line of a list entry begins: in front of its sign, which is shown, stands a place of its own. */
const listEntry = (note: string, at: number) => {
  const from = note.lastIndexOf("\n", at - 1) + 1;
  return note.startsWith("- ", from) ? from : null;
};

test("the arrow keys, Home and End lead through the words and never into a sign", async () => {
  for (const [name, note] of Object.entries(SHAPES)) {
    const page = await open(note);
    const errors = pageErrors(page);
    const lines = places(note);
    // From the line below the title on, letter by letter.
    const all = lines
      .slice(1)
      .flatMap(({ start, end }) => Array.from({ length: end - start + 1 }, (_, index) => start + index))
      // The sign of a list entry is one step.
      .filter((at) => !/\n-$/.test(note.slice(0, at)));
    const head = () => page.evaluate(() => window.noteHarness.blocks().head);
    const chosen = () =>
      page.evaluate(() => {
        const { anchor, head } = window.noteHarness.blocks();
        return [anchor, head];
      });
    try {
      await place(page, all[0]!);
      const right = [await head()];
      for (let step = 1; step < all.length; step++) {
        await page.keyboard.press("ArrowRight");
        right.push(await head());
      }
      // The caret stops in front of the sign of a list entry, as on every entry.
      const inWords = (stops: number[]) => stops.filter((stop) => all.includes(stop));
      expect(inWords(right), `${name}, to the right`).toEqual(all.slice(0, inWords(right).length));
      await place(page, all.at(-1)!);
      const left = [await head()];
      for (let step = 1; step < all.length; step++) {
        await page.keyboard.press("ArrowLeft");
        left.push(await head());
      }
      expect(inWords(left), `${name}, to the left`).toEqual(all.toReversed().slice(0, inWords(left).length));

      for (const [key, order] of [
        ["ArrowDown", lines.slice(1)],
        ["ArrowUp", lines.slice(1).toReversed()],
      ] as const) {
        await place(page, order[0]!.start);
        for (const line of order.slice(1)) {
          await page.keyboard.press(key);
          const at = await head();
          const start = listEntry(note, line.start) ?? line.start;
          expect(at >= start && at <= line.end, `${name}, ${key} into ${JSON.stringify(note.slice(line.start, line.end))}`).toBe(true);
        }
      }
      for (const { start, end } of lines.slice(1)) {
        await place(page, end);
        await page.keyboard.press("Home");
        const home = await head();
        if (listEntry(note, start) === null) expect(home, `${name}, Home`).toBe(start);
        // With Shift, Home chooses the words, and at the first letter nothing.
        await page.keyboard.press("Shift+Home");
        if (listEntry(note, start) === null) expect(await chosen(), `${name}, Shift+Home at the first letter`).toEqual([start, start]);
        await page.keyboard.press("End");
        expect(await head(), `${name}, End`).toBe(end);
        await page.keyboard.press("Shift+Home");
        if (listEntry(note, start) === null) expect(await chosen(), `${name}, Shift+Home`).toEqual([end, start]);
      }
      expect(await text(page)).toBe(note);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 120_000);

test("random keys with and without Shift never leave the caret in front of a hidden sign", async () => {
  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].flatMap((key) => [key, `Shift+${key}`]);
  for (const [name, note] of Object.entries(SHAPES)) {
    const page = await open(note);
    const next = random(7804);
    const [title, ...lines] = places(note);
    const inWords = (at: number) =>
      at <= title!.end || lines.some(({ start, end }) => (at >= start && at <= end) || at === listEntry(note, start));
    const done: string[] = [];
    try {
      await place(page, lines[0]!.start);
      for (let step = 0; step < 120; step++) {
        const key = keys[Math.floor(next() * keys.length)]!;
        await page.keyboard.press(key);
        done.push(key);
        const { anchor, head } = await page.evaluate(() => window.noteHarness.blocks());
        if (anchor === head) expect(inWords(head), `${name}, at ${head} after ${done.slice(-4).join(", ")}`).toBe(true);
      }
      expect(await text(page)).toBe(note);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("a click at the very left of a line goes to its first letter, and typing at once writes there", async () => {
  for (const width of [1000, 390])
    for (const [name, note] of Object.entries(SHAPES)) {
      const page = await open(note, width);
      try {
        for (const [index, { start, end }] of places(note).entries()) {
          if (index < 2 || start === end || listEntry(note, start) !== null) continue;
          const words = note.slice(start, end);
          const row = page.locator(".cm-content > .cm-line").nth(index);
          const box = (await row.boundingBox())!;
          for (const x of [box.x, box.x + 1]) {
            await page.mouse.click(x, box.y + box.height / 2);
            await page.keyboard.type("X");
            expect(await text(page), `${name}, ${words} at ${width} px`).toBe(`${note.slice(0, start)}X${note.slice(start)}`);
            await page.evaluate(() => window.noteHarness.undo());
            expect(await text(page)).toBe(note);
          }
        }
      } finally {
        await page.close();
      }
    }
}, 120_000);

test("a selection with the keys and the mouse over the edge of a quote", async () => {
  const note = SHAPES["a quote"];
  const page = await open(note);
  try {
    const [above, one, two] = ["Above", "One line", "and two"].map((words) => note.indexOf(words)) as [number, number, number];
    await place(page, above + 2);
    for (let step = 0; step < 2; step++) await page.keyboard.press("Shift+ArrowDown");
    expect(await caret(page)).toMatch(/^Ab\|ove\n\n> [^|]*\|[^|]*$/);
    await page.keyboard.type("x");
    expect(await text(page)).toMatch(/^# Title\n\nAbx.*ine\n> and two\n\nBelow$/);
    await page.evaluate(() => window.noteHarness.undo());

    await place(page, two);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Backspace");
    expect(await text(page)).toBe(note.replace("line\n> and", "lineand"));
    await page.evaluate(() => window.noteHarness.undo());

    // Whole lines up to the quote: one key more takes its first letter, one key back leaves the quote as it was.
    await place(page, above);
    for (let step = 0; step < 2; step++) await page.keyboard.press("Shift+ArrowDown");
    const whole = await page.evaluate(() => window.noteHarness.blocks().head);
    await page.keyboard.press("Shift+ArrowRight");
    expect(await page.evaluate(() => window.noteHarness.blocks().head)).toBe(one + 1);
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await page.evaluate(() => window.noteHarness.blocks().head)).toBe(whole);
    await page.keyboard.press("Delete");
    expect(await text(page)).toBe(note.replace("Above\n\n", ""));
    await page.evaluate(() => window.noteHarness.undo());

    const point = async (at: number) => {
      await settled(page);
      return page.evaluate((at) => {
        const words = window.noteHarness.editorText().slice(at, at + 3);
        const walker = document.createTreeWalker(document.querySelector(".cm-content")!, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent!.startsWith(words)) continue;
          const range = new Range();
          range.setStart(node, 0);
          range.setEnd(node, 1);
          const box = range.getBoundingClientRect();
          return { x: box.left, y: box.top + box.height / 2 };
        }
        throw new Error(`Missing ${words}`);
      }, at);
    };
    // The same with a letter, also when the browser takes long.
    await place(page, above, whole);
    await page.evaluate(() => {
      const { now } = Date;
      let looks = 0;
      Date.now = () => now() + 1000 * looks++;
      const back = () => {
        Date.now = now;
      };
      addEventListener("keyup", back, { once: true });
    });
    await page.keyboard.press("z");
    expect(await text(page)).toBe(note.replace("Above\n\n", "z"));
    await page.evaluate(() => window.noteHarness.undo());
    expect(await text(page)).toBe(note);

    // A whole sign goes in front of the one that is there, as in the Markdown view, which shows both.
    await place(page, above, whole);
    await page.keyboard.type("> ");
    expect(await text(page)).toBe(note.replace("Above\n\n", "> "));
    while (await page.evaluate(() => window.noteHarness.canUndo())) await page.evaluate(() => window.noteHarness.undo());
    expect(await text(page)).toBe(note);

    // A press on selected words would carry them away.
    await place(page, 0);
    const from = await point(above);
    const to = await point(two);
    await page.mouse.move(from.x + 1, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x - 12, to.y, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.press("Delete");
    // Whole lines above the line, which keeps its sign.
    expect(await text(page)).toBe(`${note.slice(0, above)}> ${note.slice(two)}`);
    await page.evaluate(() => window.noteHarness.undo());
    expect(await text(page)).toBe(note);

    const first = await point(one);
    await page.mouse.click(first.x + 20, first.y, { clickCount: 3 });
    await page.keyboard.type("New");
    expect(await text(page)).toBe(note.replace("One line", "New"));
  } finally {
    await page.close();
  }
}, 60_000);

// Only Chromium lets a test write with an input method.
test.if(browserName === "chromium")(
  "a word of an input method in place of whole lines above a sign gives the same text as in the Markdown view",
  async () => {
    for (const below of ["## Part", "> One line", "> > inside", "Plain"]) {
      const note = `# Title\n\nAbove\n\n${below}\n\nEnd`;
      for (const rich of [true, false]) {
        const page = await open(note);
        const errors = pageErrors(page);
        try {
          if (!rich) await page.evaluate(() => window.noteHarness.setRich(false));
          await place(page, note.indexOf("Above"), note.indexOf(below));
          const input = await page.context().newCDPSession(page);
          for (const text of ["n", "ni", "nih"]) {
            await input.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
            await settled(page);
          }
          await input.send("Input.insertText", { text: "日" });
          await settled(page);
          const written = note.replace("Above\n\n", "日");
          expect(await text(page), `${below}, ${rich ? "formatted" : "Markdown"}`).toBe(written);
          await page.keyboard.type("x");
          expect(await text(page), `${below}, then a letter`).toBe(written.replace("日", "日x"));
          while (await page.evaluate(() => window.noteHarness.canUndo())) await page.evaluate(() => window.noteHarness.undo());
          expect(await text(page)).toBe(note);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }
    }
  },
  60_000,
);

const paste = (page: Page, text: string, html = "") =>
  page.evaluate(
    ([text, html]) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      if (html) clipboardData.setData("text/html", html);
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    },
    [text, html] as const,
  );
const STEPS: Record<string, (page: Page) => Promise<unknown>> = {
  letters: (page) => page.keyboard.type("ab c"),
  Enter: (page) => page.keyboard.press("Enter"),
  Backspace: (page) => page.keyboard.press("Backspace"),
  Delete: (page) => page.keyboard.press("Delete"),
  "a sign": (page) => page.keyboard.type("> "),
  "a word": (page) => paste(page, "word"),
  lines: (page) => paste(page, "one\ntwo\n\nthree"),
  "a quote": (page) => paste(page, "> one\n> two"),
  "a quote of a page": (page) => paste(page, "one two", "<blockquote><p>one</p><p>two</p></blockquote>"),
  cut: (page) => page.evaluate(() => void document.execCommand("cut")),
};
const BACK_AND_FORTH: typeof STEPS = {
  ...STEPS,
  undo: (page) => page.evaluate(() => window.noteHarness.undo()),
  redo: (page) => page.evaluate(() => window.noteHarness.redo()),
};

test.each([1, 2, 3, 4])(
  "random steps give the same text as in the Markdown view, and undone the one they began with, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    const note = [
      "# Title",
      Object.values(SHAPES)
        .map((shape) => shape.split("\n").slice(2).join("\n"))
        .join("\n\n"),
      "> [!note]\n> A box\n\n> Beside it\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> Below a table\n\nThe end.",
    ].join("\n\n");
    const [formatted, markdown] = await Promise.all([open(note), open(note)]);
    await markdown.evaluate(() => window.noteHarness.setRich(false));
    const pages = [formatted, markdown];
    const errors = pages.map(pageErrors);
    const done: string[] = [];
    try {
      const walk = async (steps: typeof STEPS, count: number) => {
        for (let step = 0; step < count; step++) {
          const now = await text(formatted);
          // A table has cells of its own, which the Markdown view does not.
          const table = [now.indexOf("| a"), now.indexOf("| 1 | 2 |") + 9] as const;
          const outside = () => {
            for (;;) {
              const at = Math.floor(next() * (now.length + 1));
              // Nobody reaches the inside of the sign of a list entry, which is drawn.
              const inSign = /(?:^|\n) *-$/.test(now.slice(0, at)) && now[at] === " ";
              if ((at < table[0] - 1 || at > table[1] + 1) && !inSign) return at;
            }
          };
          const name = pick([...Object.keys(steps), "Enter twice"]);
          const lineOf = (at: number) => now.lastIndexOf("\n", at - 1) + 1;
          // Now and then whole lines, which end in front of the signs of the line below.
          const whole = next() < 0.2;
          const from = whole ? lineOf(outside()) : outside();
          const to = whole
            ? lineOf(Math.min(now.length, from + Math.floor(next() * 40)))
            : next() < 0.3
              ? Math.min(now.length, from + Math.floor(next() * 12))
              : from;
          const range = to > table[0] - 2 && from < table[1] + 2 ? [from, from] : [from, to];
          const [anchor, head] = await place(formatted, range[0]!, range[1]!);
          await place(markdown, anchor, head);
          for (const page of pages) await (steps[name] ?? steps.Enter!)(page);
          if (!steps[name]) {
            // In the Markdown view the caret also stands between the sign of a list entry and the one of a quote.
            const caret = await markdown.evaluate(() => window.noteHarness.blocks().head);
            const written = (await text(markdown)).slice(0, caret);
            if (/^[>\s]*- $/.test(written.slice(written.lastIndexOf("\n") + 1))) {
              const { anchor, head } = await formatted.evaluate(() => window.noteHarness.blocks());
              await place(markdown, anchor, head);
            }
            for (const page of pages) await steps.Enter!(page);
          }
          done.push(`${name} at ${anchor}${head === anchor ? "" : `–${head}`}`);
          const [here, there] = [await text(formatted), await text(markdown)];
          expect(here, `${done.slice(-3).join(", ")} in ${JSON.stringify(now)}`).toBe(there);
        }
      };
      await walk(STEPS, 60);
      const last = await text(formatted);
      for (const page of pages) {
        let steps = 0;
        while (await page.evaluate(() => window.noteHarness.canUndo())) {
          await page.evaluate(() => window.noteHarness.undo());
          steps++;
        }
        expect(await text(page), done.join(", ")).toBe(note);
        for (let step = 0; step < steps; step++) await page.evaluate(() => window.noteHarness.redo());
        expect(await text(page)).toBe(last);
      }
      await walk(BACK_AND_FORTH, 20);
      expect(errors).toEqual([[], []]);
    } finally {
      await Promise.all(pages.map((page) => page.close()));
    }
  },
  120_000,
);

// A person presses one key after the other, and nobody puts the caret right between them.
test.each([11, 12, 13, 14, 15, 16])(
  "random keys one after the other in front of the title, a heading and a quote give the same text as in the Markdown view, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    const STEPS_IN_FRONT: typeof STEPS = {
      Enter: STEPS.Enter!,
      Backspace: STEPS.Backspace!,
      Delete: STEPS.Delete!,
      "a sign": STEPS["a sign"]!,
      "the sign of a heading": (page) => page.keyboard.type("## "),
      letters: STEPS.letters!,
      "a word": STEPS["a word"]!,
      lines: STEPS.lines!,
      "an empty line": (page) => paste(page, "\n"),
    };
    // Most steps are the ones that stay in front of the signs.
    const names = ["Enter", "Enter", "Enter", "Backspace", "Backspace", "a sign", "the sign of a heading", ...Object.keys(STEPS_IN_FRONT)];
    const note = "# Title\n\nAbove\n\n## Part\n\nBeside\n> One line\n> > and two\n\nBelow";
    const [formatted, markdown] = await Promise.all([open(note), open(note)]);
    await markdown.evaluate(() => window.noteHarness.setRich(false));
    const pages = [formatted, markdown];
    const errors = pages.map(pageErrors);
    const head = (page: Page) => page.evaluate(() => window.noteHarness.blocks().head);
    try {
      for (const begin of [[0], [note.indexOf("Above"), note.indexOf("## Part")], [note.indexOf("Beside"), note.indexOf("> One")]]) {
        for (const page of pages) {
          while (await page.evaluate(() => window.noteHarness.canUndo())) await page.evaluate(() => window.noteHarness.undo());
          await place(page, begin[0]!, begin.at(-1));
        }
        const done: string[] = [];
        for (let step = 0; step < 14; step++) {
          const now = await text(formatted);
          // The first key is Enter: from then on the caret stands in front of the sign of the line.
          const name = step === 0 ? "Enter" : pick(names);
          const [here, there] = [await head(formatted), await head(markdown)];
          if (here !== there) {
            const line = now.lastIndexOf("\n", there - 1) + 1;
            const inFront = there < here && /^[>#\s]*$/.test(now.slice(line, there)) && !now.slice(there, here).includes("\n");
            const above = now.slice(now.lastIndexOf("\n", line - 2) + 1, line - 1);
            const wordsAbove = there === line && there > 0 && !/^[>#\s]*$/.test(above);
            const goesOn = ["Enter", "a sign", "the sign of a heading"].includes(name) || (name === "Backspace" && !wordsAbove);
            // Every other step is meant for the words, where the formatted text shows the caret.
            if (!inFront || !goesOn) await place(markdown, here);
          }
          for (const page of pages) await STEPS_IN_FRONT[name]!(page);
          done.push(name);
          const [one, other] = [await text(formatted), await text(markdown)];
          expect(one, `${done.join(", ")} in ${JSON.stringify(now)}`).toBe(other);
        }
      }
      expect(errors).toEqual([[], []]);
    } finally {
      await Promise.all(pages.map((page) => page.close()));
    }
  },
  120_000,
);

test("a second person writes in the quote, takes its sign away and adds one, and the caret stays at its letter", async () => {
  const note = "# Title\n\n> One line\n> and two\n\nBelow";
  const page = await open(note);
  const errors = pageErrors(page);
  const peer = (from: number, to: number, insert: string) =>
    page.evaluate(([from, to, insert]) => window.noteHarness.edit(from, to, insert, "peer"), [from, to, insert] as const);
  try {
    const two = note.indexOf("and two");
    for (const [offset, written] of [
      [0, "|and two"],
      [4, "and |two"],
    ] as const) {
      await place(page, two + offset);
      await peer(note.indexOf("line"), note.indexOf("line"), "long ");
      expect(await caret(page)).toBe(`> ${written}`);
      await peer(two + 3, two + 5, "");
      expect(await caret(page)).toBe(written);
      await peer(two + 3, two + 3, "> > ");
      expect(await caret(page)).toBe(`> > ${written}`);
      await page.keyboard.type("X");
      expect(await caret(page)).toBe(`> > ${written.replace("|", "X|")}`);
      await page.evaluate((note) => window.noteHarness.reset(note), note);
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390])
  test(`headings, quotes and tasks have the sizes of the note at ${width} px`, async () => {
    const page = await open(
      "# Title\n\nText\n\n# Large\n\nText\n\n## Middle\n\nText\n\n### Small\n\nText\n\n> A quote\n> > inside\n\n- [ ] Open\n- [x] Done",
      width,
    );
    try {
      const look = await page.evaluate(() => {
        const row = (words: string) => [...document.querySelectorAll(".cm-content > .cm-line")].find((line) => line.textContent === words)!;
        const top = (words: string) => {
          const range = new Range();
          range.selectNodeContents(row(words));
          return range.getBoundingClientRect();
        };
        const heading = (words: string) => {
          const { fontSize, lineHeight, fontWeight } = getComputedStyle(row(words));
          const box = row(words).getBoundingClientRect();
          const { paddingTop, paddingBottom } = getComputedStyle(row(words));
          const [start, end] = [box.top + Number.parseFloat(paddingTop), box.bottom - Number.parseFloat(paddingBottom)];
          const above = (row(words).previousElementSibling!.previousElementSibling as HTMLElement).getBoundingClientRect().bottom;
          const below = (row(words).nextElementSibling!.nextElementSibling as HTMLElement).getBoundingClientRect().top;
          return [fontSize, lineHeight, fontWeight, Math.round(start - above), Math.round(end - start), Math.round(below - end)].join(" ");
        };
        const quote = (words: string) => Math.round(top(words).left - row("Text").getBoundingClientRect().left);
        const boxes = [...document.querySelectorAll<HTMLElement>(".custom-list-task-marker")].map((box) => box.getBoundingClientRect());
        // The row also has the box in it.
        const words = (words: string) => {
          const text = document.createTreeWalker(row(words), NodeFilter.SHOW_TEXT);
          while (text.nextNode() && text.currentNode.nodeValue !== words);
          const range = new Range();
          range.selectNodeContents(text.currentNode);
          return range.getBoundingClientRect();
        };
        return {
          large: heading("Large"),
          middle: heading("Middle"),
          small: heading("Small"),
          quote: [quote("A quote"), quote("inside")],
          boxes: boxes.map((box) => [box.width, box.height]),
          beside: [words("Open").left - boxes[0]!.right, words("Done").left - boxes[1]!.right].map(Math.round),
          step: Math.round((boxes[1]!.top - boxes[0]!.top) * 10) / 10,
          done: getComputedStyle(row("Done")).textDecorationLine,
          quiet: getComputedStyle(row("Done")).color !== getComputedStyle(row("Open")).color,
        };
      });
      expect(look).toEqual({
        large: "25px 32px 600 36 32 12",
        middle: "19px 26px 600 30 26 12",
        // The empty line above it is higher than the 24 px that its own room asks for.
        small: "16.5px 25px 600 26 25 8",
        quote: [19, 38],
        boxes: [
          [18, 18],
          [18, 18],
        ],
        beside: [10, 10],
        step: 32,
        done: "none",
        quiet: true,
      });
      // A screen reader says what the colour shows.
      expect(await page.getByRole("checkbox", { name: "Task", checked: true }).count()).toBe(1);
      expect(await page.getByRole("checkbox", { name: "Task", checked: false }).count()).toBe(1);
      expect(await page.getByRole("heading", { name: "Middle", level: 2 }).count()).toBe(1);
      expect(await page.getByRole("blockquote").count()).toBe(2);
    } finally {
      await page.close();
    }
  }, 30_000);
