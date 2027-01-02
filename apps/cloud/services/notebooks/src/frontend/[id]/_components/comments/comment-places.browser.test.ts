import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { NOW, startNotePage } from "../head/note-page.browser-fixture";

// On the note's own page: each comment stands on a card beside its passage where there is room, and behind a face
// elsewhere. Which of the two is a matter of layout, so only a real engine can tell.
let site: Awaited<ReturnType<typeof startNotePage>>;
let browser: Browser;
beforeAll(async () => {
  site = await startNotePage();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  site?.stop();
});

const SENTENCE = "The crew keeps the paths free and tells the office about changes before leaving. ";
const table = (columns: number, rows = 5) => {
  const row = (cell: (column: number) => string) => `| ${Array.from({ length: columns }, (_, column) => cell(column)).join(" | ")} |`;
  return [
    row((column) => `Column ${column + 1}`),
    row(() => "---"),
    ...Array.from({ length: rows }, (_, index) => row((column) => `Value ${index}.${column}`)),
  ].join("\n");
};
const PEOPLE = ["Ada Renz", "Jonas Kern", "Mira Solberg", "Lena Hartwig"];
/** A comment on a passage of the text. */
const comment = (text: string, number: number, quote: string, body: string, extra: Partial<Annotation> = {}): Annotation => {
  const from = text.indexOf(quote);
  if (from < 0) throw new Error(`Not in the note: ${quote}`);
  return {
    id: `00000000-0000-4000-9000-${String(number).padStart(12, "0")}`,
    noteId: "note01",
    from,
    to: from + quote.length,
    orphan: false,
    startRel: "",
    endRel: "",
    restoreRevision: "0",
    quote,
    prefix: "",
    suffix: "",
    body,
    suggestion: null,
    suggestionState: null,
    suggestionStateBy: null,
    suggestionStateAt: null,
    suggestionStateVia: null,
    state: "open",
    stateBy: null,
    stateAt: null,
    stateVia: null,
    author: { kind: "user", id: `u${number % PEOPLE.length}`, name: PEOPLE[number % PEOPLE.length]!, avatarHash: null },
    via: null,
    createdAt: NOW,
    editedAt: null,
    canEdit: false,
    canDelete: false,
    replies: [],
    repliesNextCursor: null,
    headingPath: [],
    acceptedOperationId: null,
    ...extra,
  };
};

const TEXT = [
  "# Summer festival",
  SENTENCE.repeat(3),
  `Alpha bravo charlie delta echo. ${SENTENCE.repeat(3)}`,
  table(12),
  `Below the wide table. ${SENTENCE.repeat(2)}`,
  table(3),
  `Golf hotel india juliet. ${SENTENCE.repeat(6)}`,
  ...Array(5).fill(SENTENCE.repeat(5)),
  "@stock\n| Item | Count |\n| --- | --- |\n| Tents | 12 |\n| Lamps | 30 |",
  `Before the chart. ${SENTENCE.repeat(2)}`,
  ":::chart\ntype: bar\ntitle: Count\ndata: @stock\nx: Item\ny: Count\n:::",
  `Kilo lima. ${SENTENCE.repeat(5)}`,
  ...Array(4).fill(SENTENCE.repeat(5)),
].join("\n\n");
const COMMENTS = [
  comment(TEXT, 1, "Summer", "Is this the final title?"),
  comment(TEXT, 2, "bravo", "Is that enough for two talks at once?"),
  comment(TEXT, 3, "delta", "Yes, if we add two stools."),
  comment(TEXT, 4, "Below the wide", "Which table?"),
  comment(TEXT, 5, "Golf", "One"),
  comment(TEXT, 6, "hotel", "A long remark that nobody reads to its end. ".repeat(20)),
  comment(TEXT, 7, "india", "Three"),
  comment(TEXT, 8, "juliet", "Four"),
  comment(TEXT, 9, "Before the chart", "Which chart?"),
  comment(TEXT, 10, "Kilo", "The last one"),
];

const open = async (text: string, annotations: Annotation[], width = 1700, height = 900) => {
  const page = await (await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" })).newPage();
  const errors = pageErrors(page);
  await page.goto(site.serve({ text, annotations }));
  await page.locator('.cm-content[contenteditable="true"]').waitFor();
  await settled(page);
  return { page, errors, close: () => page.context().close() };
};
/** The first edit of a page opens its connection; only then does it learn what others write. The text ends as it was. */
const connect = async (page: Page) => {
  const text = site.text();
  const arrives = async (there: () => boolean) => {
    for (let wait = 0; !there(); wait++) {
      if (wait > 200) throw new Error("The edit did not reach the server");
      await Bun.sleep(50);
    }
  };
  await page.locator(".cm-content").focus();
  await page.keyboard.type("x");
  await arrives(() => site.text() !== text);
  await page.keyboard.press("Backspace");
  await arrives(() => site.text() === text);
  await settled(page);
};
type Box = { left: number; top: number; right: number; bottom: number };
type Shown = { cards: Record<string, Box>; faces: string[]; wrong: string[] };
/** Where the comments stand now, and everything that must never be. */
const look = (page: Page, ids: string[]): Promise<Shown> =>
  page.evaluate((ids) => {
    const box = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    type Box = ReturnType<typeof box>;
    const covers = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const port = document.querySelector(".k2b-scroll-area")!;
    const content = document.querySelector(".cm-content")!;
    const edge = port.getBoundingClientRect().left + port.clientWidth;
    const textEnd = content.getBoundingClientRect().right;
    const drawn = [...document.querySelectorAll<HTMLElement>(".notebook-comments > .notebook-comment")].filter(
      (card) => getComputedStyle(card).visibility === "visible",
    );
    const beside = drawn.filter((card) => card.dataset.place === "beside");
    const faces = [...document.querySelectorAll<HTMLElement>(".notebook-comments-face")];
    // The box of a table reaches to the note's edge; its columns say how wide it is.
    const wide = [...content.querySelectorAll<HTMLElement>(".k2b-ste-table, .cm-query-block-widget")]
      .map((element) => {
        const columns = element.querySelector(":scope > table")?.getBoundingClientRect().right ?? Number.POSITIVE_INFINITY;
        return { ...box(element), right: Math.min(element.getBoundingClientRect().right, columns) };
      })
      .filter(({ right }) => right > textEnd + 4);
    const wrong: string[] = [];
    const name = (element: HTMLElement) => element.dataset.annotationCard?.slice(-2) ?? `face ${element.dataset.comments?.slice(-2)}`;
    const stands = [...beside, ...faces];
    for (const [index, one] of stands.entries()) {
      for (const other of stands.slice(index + 1)) if (covers(box(one), box(other))) wrong.push(`${name(one)} covers ${name(other)}`);
      if (box(one).right > edge) wrong.push(`${name(one)} reaches past the note`);
    }
    for (const card of beside) {
      if (wide.some((other) => covers(box(card), other))) wrong.push(`${name(card)} covers something wide`);
      if (box(card).left < textEnd) wrong.push(`${name(card)} covers the text`);
      if (box(card).right - box(card).left < 199.5) wrong.push(`${name(card)} is narrow`);
    }
    if (port.scrollWidth > port.clientWidth) wrong.push("the note scrolls sideways");
    if (document.documentElement.scrollWidth > innerWidth) wrong.push("the page scrolls sideways");
    // Columns that go on beside a table pass below the strip of its plus, or fade out in the margin of a phone.
    const cells = [...content.querySelectorAll<HTMLElement>(".k2b-ste-table")].flatMap((table) => {
      const end = table.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(table).gridTemplateColumns.split(" ").at(-1)!);
      return [...table.querySelectorAll("th, td")]
        .map(box)
        .flatMap((cell) => (cell.left < end ? [{ ...cell, right: Math.min(cell.right, end) }] : []));
    });
    for (const face of faces) if (cells.some((cell) => covers(box(face), cell))) wrong.push(`${name(face)} covers a cell`);
    const waiting = faces.flatMap((face) => face.dataset.comments!.split(" "));
    for (const id of ids) {
      const times = beside.filter((card) => card.dataset.annotationCard === id).length + waiting.filter((other) => other === id).length;
      if (times !== 1) wrong.push(`${id.slice(-2)} stands ${times} times`);
    }
    return { cards: Object.fromEntries(beside.map((card) => [card.dataset.annotationCard!, box(card)])), faces: waiting, wrong };
  }, ids);
const ids = (items: Annotation[]) => items.map((item) => item.id);
const id = (number: number) => COMMENTS[number - 1]!.id;
const scroll = (page: Page, top: number) =>
  page.evaluate((top) => {
    document.querySelector(".k2b-scroll-area")!.scrollTop = top;
  }, top);

describe("where comments stand", () => {
  test("at every width, no comment covers another one, the text or something wide, and the page gets no wider", async () => {
    const { page, errors, close } = await open(TEXT, COMMENTS);
    try {
      /** The narrowest window with a card, to look closely around it. */
      let first = 0;
      const see = async (width: number) => {
        await page.setViewportSize({ width, height: 900 });
        for (const top of [0, 900]) {
          await scroll(page, top);
          await settled(page);
          const { cards, wrong } = await look(page, ids(COMMENTS));
          expect(wrong, `${width} px, scrolled ${top}`).toEqual([]);
          const room = await page.evaluate(() => {
            const port = document.querySelector(".k2b-scroll-area")!;
            return (
              port.getBoundingClientRect().left + port.clientWidth - document.querySelector(".cm-content")!.getBoundingClientRect().right
            );
          });
          // the text, 28 px, the card, 44 px
          if (room < 272) expect(Object.keys(cards), `${width} px`).toEqual([]);
          else {
            // below the small table, whose height leaves no room for a card
            expect(Object.keys(cards), `${width} px, scrolled ${top}`).toContain(id(5));
            first ||= width;
          }
        }
      };
      for (let width = 390; width <= 1600; width += 55) await see(width);
      expect(first).toBeGreaterThan(0);
      for (let width = first - 56; width <= first; width += 8) await see(width);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 120_000);

  test("one note has both: a card beside the text, and a face beside a wide table or a chart", async () => {
    const { page, close } = await open(TEXT, COMMENTS);
    try {
      const top = await look(page, ids(COMMENTS));
      expect(top.wrong).toEqual([]);
      expect(Object.keys(top.cards)).toContain(id(1));
      expect(Object.keys(top.cards)).toContain(id(5));
      // The second card of the line above the wide table would reach into it.
      expect(top.faces).toContain(id(3));
      await scroll(page, 1400);
      await settled(page);
      const below = await look(page, ids(COMMENTS));
      expect(below.wrong).toEqual([]);
      expect(below.faces).toContain(id(9));
      expect(Object.keys(below.cards)).toContain(id(10));
    } finally {
      await close();
    }
  }, 60_000);

  test("a card becomes a face while a table grows into its place, and comes back, with the cursor in its field all the while", async () => {
    const text = `# Plan\n\nMike november. ${SENTENCE.repeat(4)}\n\n${SENTENCE.repeat(6)}`;
    const items = [comment(text, 1, "Plan", "Is this the plan we agreed on? ".repeat(7))];
    const { page, errors, close } = await open(text, items);
    try {
      const card = page.locator(`[data-annotation-card="${items[0]!.id}"]`);
      const field = card.getByRole("textbox", { name: "Reply" });
      await connect(page);
      expect(await card.getAttribute("data-place")).toBe("beside");
      await field.click();
      await page.keyboard.type("Nearly");
      // Somebody else adds a table on the height of the card. Also one with two columns is as wide as the note.
      const grown = `${table(2)}\n\n`;
      site.write((content) => content.insert(content.toString().indexOf("Mike november."), grown));
      await page.locator('.notebook-comments > [data-place="open"]').waitFor();
      await page.keyboard.type(" every");
      await settled(page);
      expect((await look(page, ids(items))).wrong).toEqual([]);
      site.write((content) => {
        content.delete(content.toString().indexOf(grown), grown.length);
      });
      await page.locator('.notebook-comments > [data-place="beside"]').waitFor();
      await page.keyboard.type("thing");
      expect(await field.inputValue()).toBe("Nearly everything");
      expect(await page.locator(".notebook-comments-face").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("beside a table a comment waits behind a face that covers no cell, and the keyboard opens it", async () => {
    const text = `# Plan\n\nAbove the table. ${SENTENCE}\n\n${table(2, 3)}\n\nBelow the table. ${SENTENCE.repeat(4)}`;
    const items = [
      comment(text, 1, "Above", "Who wrote this?"),
      comment(text, 2, "Value 1.1", "Is this number right?"),
      comment(text, 3, "Below", "And this?"),
    ];
    const { page, errors, close } = await open(text, items);
    try {
      for (const width of [1700, 1440, 1100, 900, 820, 600, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const { faces, wrong } = await look(page, ids(items));
        expect(wrong, `${width} px`).toEqual([]);
        expect(faces, `${width} px`).toContain(items[1]!.id);
        // from the card of the passage above the table to the face beside it
        await page.locator(".cm-content [data-annotation]", { hasText: "Above" }).click();
        await page.keyboard.press("Escape");
        await page.locator(".cm-content").focus();
        await page.keyboard.press("Alt+Enter");
        await page.waitForFunction(() => !!(document.activeElement as HTMLElement | null)?.dataset.annotationCard);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        const card = page.locator(`.notebook-comments > [data-annotation-card="${items[1]!.id}"][data-place="open"]`);
        await card.waitFor();
        await page.keyboard.press("Escape");
        await card.waitFor({ state: "detached" });
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("the window changes while somebody answers: the words and the cursor stay, beside the text, over it and on a phone", async () => {
    const { page, errors, close } = await open(TEXT, COMMENTS);
    try {
      const field = () => page.locator(`[data-annotation-card="${id(5)}"]`).getByRole("textbox", { name: "Reply" });
      await field().click();
      let words = "";
      for (const width of [1700, 1000, 1400, 390, 1700, 390, 1000]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        expect(await page.evaluate(() => document.activeElement?.tagName), `${width} px after ${words}`).toBe("TEXTAREA");
        await page.keyboard.type(`${width} `);
        words += `${width} `;
        expect(await field().inputValue(), `${width} px`).toBe(words);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("a picture that arrives late takes the cards along, and nothing moves when the editor takes over", async () => {
    const text = `# Harbour\n\n${table(12, 2)}\n\n![Pier](attach://File01)\n\nOscar papa. ${SENTENCE.repeat(3)}\n\n${SENTENCE.repeat(6)}`;
    const items = [comment(text, 1, "Harbour", "Good title"), comment(text, 2, "Oscar", "Who is that?")];
    const page = await (await browser.newContext({ viewport: { width: 1700, height: 1000 }, reducedMotion: "reduce" })).newPage();
    try {
      const code = Promise.withResolvers<void>();
      const picture = Promise.withResolvers<void>();
      await page.route("**/harness.js", async (route) => {
        await code.promise;
        await route.continue();
      });
      await page.route("**/content*", async (route) => {
        await picture.promise;
        await route.continue();
      });
      await page.goto(site.serve({ text, annotations: items }), { waitUntil: "commit" });
      await page.locator("#notebook-note-preview table").waitFor();
      /** The title and the table, and how far its columns reach. The picture below has no size yet. */
      const places = (scope: string) =>
        page.evaluate((scope) => {
          const root = document.querySelector(scope)!;
          return [
            ...["Harbour", "Column 1"].map((words) => {
              const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) if (walker.currentNode.textContent!.includes(words)) break;
              const line = document.createRange();
              line.selectNodeContents(walker.currentNode);
              return Math.round(line.getBoundingClientRect().top);
            }),
            Math.round(root.querySelector("table")!.getBoundingClientRect().right),
          ];
        }, scope);
      // settled: the server's own picture is the subject, before any code of the page has run
      const before = await places("#notebook-note-preview");
      code.resolve();
      await page.locator(`.notebook-comments > [data-annotation-card="${items[1]!.id}"][data-place]`).waitFor();
      const after = await places(".cm-content");
      for (const [index, place] of before.entries()) expect(Math.abs(after[index]! - place), `${index}`).toBeLessThanOrEqual(1);
      picture.resolve();
      await page.waitForFunction(() => [...document.images].every((image) => image.complete));
      await settled(page);
      const shown = await look(page, ids(items));
      expect(shown.wrong).toEqual([]);
      const passage = (await page.locator(".cm-content [data-annotation]").nth(1).boundingBox())!;
      expect(Math.abs(shown.cards[items[1]!.id]!.top + 8 - passage.y)).toBeLessThan(4);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("a click into a card's field moves nothing and takes the next words at once", async () => {
    // so high that nothing has to scroll
    const { page, close } = await open(TEXT, COMMENTS, 1700, 2800);
    try {
      const before = await look(page, ids(COMMENTS));
      for (const number of [7, 5, 8]) {
        await page
          .locator(`[data-annotation-card="${id(number)}"]`)
          .getByRole("textbox", { name: "Reply" })
          .click();
        await page.keyboard.type("ab");
        await settled(page);
        expect((await look(page, ids(COMMENTS))).cards, `${number}`).toEqual(before.cards);
      }
    } finally {
      await close();
    }
  }, 60_000);

  test("keyboard and screen reader find the way from a passage to its comment and back, on a card and behind a face", async () => {
    const { page, close } = await open(TEXT, COMMENTS, 1700, 2800);
    try {
      const focused = () =>
        page.evaluate(() => {
          const element = document.activeElement as HTMLElement;
          return { card: element.dataset.annotationCard, about: element.getAttribute("aria-description") };
        });
      for (const [number, place, quote] of [
        [5, "beside", "Golf"],
        [3, "open", "delta"],
      ] as const) {
        await page.locator(".cm-content [data-annotation]", { hasText: quote }).click();
        await page.keyboard.press("Escape");
        // the caret stands in the passage; the card opens with the keys
        await page.locator(".cm-content").focus();
        await page.keyboard.press("Alt+Enter");
        const card = page.locator(`.notebook-comments > [data-annotation-card="${id(number)}"][data-active]`);
        await card.waitFor();
        await page.waitForFunction(() => !!(document.activeElement as HTMLElement | null)?.dataset.annotationCard);
        expect(await focused()).toEqual({ card: id(number), about: `Comment on “${quote}”` });
        expect(await card.getAttribute("data-place")).toBe(place);
        await page.keyboard.press("Escape");
        expect(await card.count()).toBe(0);
        expect(await page.evaluate(() => !!document.activeElement?.closest(".cm-content"))).toBe(true);
      }
      const face = page.getByRole("button", { name: "Comment by Jonas Kern" });
      expect(await face.getAttribute("aria-expanded")).toBe("false");
      await face.focus();
      // the face and its passage mark each other, also while the mouse is on another passage
      await page.locator(".cm-content [data-annotation]", { hasText: "delta" }).hover();
      await settled(page);
      expect(await page.locator(".cm-content [data-annotation][data-strong]").textContent()).toBe("Before the chart");
      await page.keyboard.press("Enter");
      expect(await face.getAttribute("aria-expanded")).toBe("true");
      await page.keyboard.press("Tab");
      expect((await focused()).card).toBe(id(9));
      await face.click();
      expect(await page.locator('.notebook-comments > [data-place="open"]').count()).toBe(0);
    } finally {
      await close();
    }
  }, 60_000);

  test("on a phone with touch, a tapped face opens its card at the passage, and the page gets no wider", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
      await page.goto(site.serve({ text: TEXT, annotations: COMMENTS }));
      await page.locator('.cm-content[contenteditable="true"]').waitFor();
      await settled(page);
      expect((await look(page, ids(COMMENTS))).wrong).toEqual([]);
      await page.locator(".notebook-comments-face").first().tap();
      const card = page.locator('.notebook-comments > [data-place="open"]');
      await card.waitFor();
      await settled(page);
      expect((await look(page, ids(COMMENTS))).wrong).toEqual([]);
      const box = (await card.boundingBox())!;
      expect(box.width).toBe(300);
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The same numbers in every run.
  const numbers = (seed: number) => () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
  for (const seed of [1, 2, 3, 4])
    test(`in a random note, every step leaves each comment in a free place (${seed})`, async () => {
      const next = numbers(seed * 7919);
      const pick = (count: number) => Math.floor(next() * count);
      const parts = ["# Random note"];
      const passages: string[] = [];
      for (let part = 0; part < 14; part++) {
        const words = Array.from({ length: 1 + pick(5) }, (_, word) => `word${part}x${word}`);
        if (pick(3)) passages.push(...words.filter(() => pick(3)));
        parts.push(`${words.join(" ")} ${SENTENCE.repeat(pick(5))}`);
        if (!pick(3)) parts.push(table(pick(2) ? 2 + pick(3) : 9 + pick(5), 1 + pick(6)));
      }
      const text = parts.join("\n\n");
      const items = passages.map((quote, index) =>
        comment(text, index + 1, quote, "A remark. ".repeat(1 + pick(pick(4) ? 6 : 60)), {
          state: pick(9) ? "open" : "resolved",
        }),
      );
      const visible = items.filter((item) => item.state === "open");
      const { page, errors, close } = await open(text, items, 1600);
      try {
        await connect(page);
        for (let step = 0; step < 18; step++) {
          const action = ["width", "width", "write", "table", "open", "scroll"][pick(6)]!;
          if (action === "width") await page.setViewportSize({ width: 390 + pick(1400), height: 900 });
          if (action === "scroll") await scroll(page, pick(2200));
          if (action === "write")
            site.write((content) => content.insert(content.toString().indexOf("word3x0"), pick(2) ? "New line\n\n" : SENTENCE));
          if (action === "table")
            site.write((content) => {
              const now = content.toString();
              const rows = [...now.matchAll(/^\|.*\|$/gm)];
              const row = rows[pick(rows.length)];
              // a long word makes its column wide
              if (row) content.insert(row.index + 2, "x".repeat(pick(90)));
            });
          if (action === "open") {
            const handle = page.locator(".notebook-comments-face, .notebook-comments > [data-place] p").nth(pick(4));
            if (await handle.isVisible()) await handle.click();
          }
          await settled(page);
          const { wrong } = await look(page, ids(visible));
          expect(wrong, `step ${step}, ${action}`).toEqual([]);
        }
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 90_000);
});
