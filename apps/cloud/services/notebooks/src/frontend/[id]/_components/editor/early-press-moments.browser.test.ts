import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { TOGGLE_RICH_MODE_EVENT } from "../detail/events";
import { collectErrors, notes, openEarly, serverState, settle, snapshot, startNoteServer } from "./note-preview.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNoteServer>>;
beforeAll(async () => {
  server = await startNoteServer();
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** Everything whose press changes the note, and what the text says once it was done exactly once. */
const CHANGES: Record<string, { element: (view: Locator) => Locator; before: string; after: string }> = {
  "a task": {
    element: (view) => view.locator('input[type="checkbox"]').first(),
    before: "- [ ] Erste Aufgabe",
    after: "- [x] Erste Aufgabe",
  },
  "the x of a tag": {
    element: (view) => view.locator('[data-line]:has-text("Ein Satz"), .cm-line:has-text("Ein Satz")').locator(".cm-tag-remove"),
    before: "Ein Satz mit #lager darin.",
    after: "Ein Satz mit darin.",
  },
  "the x of a tag in a table": {
    element: (view) => view.locator(".k2b-ste-table .cm-tag-remove"),
    before: "| Halle #tor | 1 |",
    after: "| Halle | 1 |",
  },
  "+ Row": {
    element: (view) => view.locator(".k2b-ste-addRow"),
    before: "| Rampe | 2 | |\n\n",
    after: "| Rampe | 2 | |\n|  |  |  |\n\n",
  },
};
const names = Object.keys(CHANGES);
/** Markdown mode lines a table up and shows its results behind the formulas. */
const plain = (text: string) =>
  text
    .split("## Ein Abschnitt")[0]!
    .replace(/ → \d+/g, "")
    .replace(/\| +(?=\|)/g, "|")
    .replace(/ +/g, " ")
    .replace(/-{3,}/g, "---");
/** The beginning of the note after these presses. */
const textAfter = (pressed: string[]) => {
  let { text } = notes.press;
  for (const name of pressed) {
    expect(text).toContain(CHANGES[name]!.before);
    text = text.replace(CHANGES[name]!.before, CHANGES[name]!.after);
  }
  return text;
};
const CHANGED = "The note changed here while it was opening.";

/** Holds the document of the note until `open`. */
const holdDocument = async (page: Page) => {
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  await page.route("**/notes/note01/document**", async (route) => {
    await held;
    await route.continue();
  });
  return () => open();
};
const writable = (page: Page) => page.locator('.cm-content[contenteditable="true"]').waitFor();

type Place = { text: string; below: number };
/** The first paragraph below the top edge, or the one that says `text`, and its distance from there. */
const readingPlace = (page: Page, text?: string): Promise<Place | null> =>
  // settled: the callers have waited for the frames after the last change, and the place at this moment is the subject.
  page.evaluate(async (text) => {
    // As painted: the contents may be drawn anew at any time, and the note makes up for it before the next paint.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    const port = [...document.querySelectorAll(".k2b-scroll-area")].find((port) => port.querySelector(".cm-content, [data-line]"))!;
    const edge = port.getBoundingClientRect().top;
    const row = [...port.querySelectorAll(".cm-line, .notebook-note-preview__line")].find((row) =>
      text === undefined ? row.getBoundingClientRect().top >= edge && row.textContent!.trim() : row.textContent === text,
    );
    return row ? { text: row.textContent!, below: row.getBoundingClientRect().top - edge } : null;
  }, text);
const expectSamePlace = async (page: Page, before: Place | null) => {
  const now = await readingPlace(page, before!.text);
  expect(now).toEqual({ text: before!.text, below: expect.any(Number) });
  expect(Math.abs(now!.below - before!.below)).toBeLessThanOrEqual(1);
};

/** Scrolls to the top as a person does: the note then no longer keeps the place where they read. */
const scrollToTop = async (page: Page) => {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("wheel"));
    document.querySelector(".cm-content")!.closest(".k2b-scroll-area")!.scrollTo(0, 0);
  });
  await settle(page);
};

/** The document itself: its beginning in Markdown, and that the formatted note shows the same. */
const expectDocument = async (page: Page, pressed: string[]) => {
  await scrollToTop(page);
  const task = page.locator('.cm-content input[type="checkbox"]').first();
  expect(await task.isChecked()).toBe(pressed.includes("a task"));
  await page.evaluate((type) => window.dispatchEvent(new CustomEvent(type)), TOGGLE_RICH_MODE_EVENT);
  await page.locator(".cm-line").filter({ hasText: "# Drücken" }).waitFor();
  await scrollToTop(page);
  const shown = (await page.locator(".cm-line").allTextContents()).join("\n");
  expect(plain(shown)).toBe(plain(textAfter(pressed)));
};

const openPage = (width: number) =>
  browser.newContext(
    width === 390
      ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" }
      : { viewport: { width, height: 1000 }, reducedMotion: "reduce" },
  );

const MOMENTS = ["before the page's code runs", "while the editor loads", "while the document opens"] as const;
const MOVES = ["stays", "scrolls far", "uses a contents link"] as const;
for (const width of [1440, 390])
  for (const moment of MOMENTS)
    for (const move of MOVES)
      test(`every change is done once at its place: pressed ${moment}, the person ${move}, ${width}px`, async () => {
        const context: BrowserContext = await openPage(width);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        const errors = collectErrors(page);
        const press = (element: Locator) => (width === 390 ? element.tap() : element.click());
        let open = () => {};
        try {
          open = await holdDocument(page);
          const { preview, release, takeOver } = await openEarly(page, "press&page&anew=wait");
          const old = await preview.elementHandle();
          const drawnAnew = async () => {
            release();
            await page.waitForFunction((old) => !old?.isConnected, old);
          };
          const startEditor = async () => {
            await page.evaluate(() => window.dispatchEvent(new Event("start-editor")));
            await takeOver();
          };
          if (moment !== "before the page's code runs") await drawnAnew();
          if (moment === "while the document opens") await startEditor();
          await settle(page);
          const view = moment === "while the document opens" ? page.locator(".cm-content") : preview;
          // A phone adds a row through the menu of the table and shows no button for it.
          const here = width === 390 ? names.filter((name) => name !== "+ Row") : names;
          for (const name of here) await press(CHANGES[name]!.element(view));
          if (move === "scrolls far")
            await view
              .locator("[data-line], .cm-line")
              .first()
              .evaluate((row) => {
                row.closest(".k2b-scroll-area")!.scrollTop = 1800;
              });
          if (move === "uses a contents link") await press(view.locator(".notebook-book-toc a", { hasText: "Ganz unten" }));
          await settle(page);
          // An early contents link waits for the editor, like the changes.
          const goes = move !== "uses a contents link" || moment === "while the document opens";
          const place = await readingPlace(page);
          if (moment === "before the page's code runs") {
            await drawnAnew();
            await settle(page);
            await expectSamePlace(page, place);
          }
          if (moment !== "while the document opens") await startEditor();
          open();
          await writable(page);
          await settle(page);
          if (goes) await expectSamePlace(page, place);
          else {
            // With the caret in it, the heading shows its Markdown.
            const heading = await readingPlace(page, "## Ganz unten");
            expect(heading?.below).toBeGreaterThanOrEqual(0);
            expect(heading?.below).toBeLessThan(1000);
          }
          // Nobody writes in a cell that the person does not see.
          if (move !== "stays") expect(await page.locator(".k2b-ste-cell:focus").count()).toBe(0);
          expect(await page.getByText(CHANGED).count()).toBe(0);
          await expectDocument(page, here);
          expect(errors).toEqual([]);
        } finally {
          open();
          await context.close();
        }
      }, 40_000);

/** What a person can press besides, and what stands there once it was done exactly once. */
const OTHERS: Record<string, { element: (view: Locator) => Locator; done: (page: Page) => Promise<unknown> }> = {
  // Pressed twice, the section would be open again.
  "the arrow of a section": {
    element: (view) =>
      view.locator('[data-line]:has-text("Ein Abschnitt"), .cm-line:has-text("Ein Abschnitt")').locator(".note-section-arrow"),
    done: (page) => page.locator(".cm-line").filter({ hasText: "Dieser Text gehört dazu." }).waitFor({ state: "detached" }),
  },
  "the button that copies a result": {
    element: (view) => view.locator(".cm-notebook-formula-copy"),
    done: async (page) => expect(await page.evaluate(() => Reflect.get(window, "copied"))).toEqual(["2"]),
  },
  "the button for one more tag": {
    element: (view) => view.locator(".cm-tag-add").first(),
    done: (page) => page.locator(".nb-tag-picker").waitFor(),
  },
  "the button that shows a block's source": {
    element: (view) => view.getByRole("button", { name: "Show source" }),
    done: (page) => page.locator(".cm-line").filter({ hasText: ":::toc" }).waitFor(),
  },
};
/** A block shows its source while the caret stands there, and the choice of a tag takes the caret away. */
const TOGETHER = {
  "a section, a copy and a tag": Object.values(OTHERS).slice(0, -1),
  "the source of a block": Object.values(OTHERS).slice(-1),
};
const recordCopies = (page: Page) =>
  page.addInitScript(() => {
    const copied: string[] = [];
    Reflect.set(window, "copied", copied);
    const writeText = async (text: string) => void copied.push(text);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });

for (const width of [1440, 390])
  for (const [moment, [what, pressed]] of MOMENTS.flatMap((moment) => Object.entries(TOGETHER).map((group) => [moment, group] as const)))
    test(`a press that leaves the text as it is comes too when the person scrolls far: ${what}, pressed ${moment}, ${width}px`, async () => {
      const context = await openPage(width);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors = collectErrors(page);
      let open = () => {};
      try {
        await recordCopies(page);
        open = await holdDocument(page);
        const { preview, release, takeOver } = await openEarly(page, "press&page&anew=wait");
        const drawnAnew = async () => {
          const old = await preview.elementHandle();
          release();
          await page.waitForFunction((old) => !old?.isConnected, old);
        };
        const startEditor = async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("start-editor")));
          await takeOver();
        };
        if (moment !== "before the page's code runs") await drawnAnew();
        if (moment === "while the document opens") await startEditor();
        await settle(page);
        const view = moment === "while the document opens" ? page.locator(".cm-content") : preview;
        for (const { element } of pressed) await (width === 390 ? element(view).tap() : element(view).click());
        await view
          .locator("[data-line], .cm-line")
          .first()
          .evaluate((row) => {
            row.closest(".k2b-scroll-area")!.scrollTop = 1800;
          });
        await settle(page);
        const place = await readingPlace(page);
        if (moment === "before the page's code runs") await drawnAnew();
        if (moment !== "while the document opens") await startEditor();
        open();
        await writable(page);
        await settle(page);
        await expectSamePlace(page, place);
        await scrollToTop(page);
        for (const { done } of pressed) await done(page);
        expect(await page.getByText(CHANGED).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        open();
        await context.close();
      }
    }, 40_000);

/** The two halves of one press. A finger's mouse events and its click come right after it has left. */
const HALVES: Record<string, (page: Page, element: Locator) => Promise<{ down: () => Promise<unknown>; up: () => Promise<unknown> }>> = {
  "a mouse": async (page, element) => {
    await element.hover();
    return { down: () => page.mouse.down(), up: () => page.mouse.up() };
  },
  "a finger": async (page, element) => {
    // settled: the callers have waited for the frames after the last change.
    const box = (await element.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const send = (...types: string[]) =>
      page.evaluate(
        ({ types, x, y }) => {
          for (const type of types) {
            const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1, pointerType: "touch", isPrimary: true };
            document.elementFromPoint(x, y)!.dispatchEvent(new PointerEvent(type, init));
          }
        },
        { types, ...at },
      );
    return { down: () => send("pointerdown"), up: () => send("pointerup", "mousedown", "mouseup", "click") };
  },
  "the space key": async (page, element) => {
    await element.focus();
    return { down: () => page.keyboard.down("Space"), up: () => page.keyboard.up("Space") };
  },
};
/** What happens between the two halves. */
const ACROSS = ["the early view is drawn anew", "the editor comes", "the document opens"] as const;
for (const across of ACROSS)
  for (const by of Object.keys(HALVES))
    for (const [what, pressed] of [
      ["what changes the text", names],
      ["what leaves it as it is", Object.keys(OTHERS)],
    ] as const)
      test(`one press is one action when ${across} in the middle of it: ${what}, ${by}`, async () => {
        const found: string[] = [];
        for (const name of pressed) {
          const context = await openPage(1440);
          const page = await context.newPage();
          page.setDefaultTimeout(10_000);
          let open = () => {};
          try {
            await recordCopies(page);
            open = await holdDocument(page);
            const { preview, release, takeOver } = await openEarly(page, "press&page&anew=wait");
            const drawnAnew = async () => {
              const old = await preview.elementHandle();
              release();
              await page.waitForFunction((old) => !old?.isConnected, old);
            };
            const startEditor = () => page.evaluate(() => window.dispatchEvent(new Event("start-editor")));
            if (across !== "the early view is drawn anew") await drawnAnew();
            if (across === "the document opens") {
              await startEditor();
              await takeOver();
            }
            await settle(page);
            const view = across === "the document opens" ? page.locator(".cm-content") : preview;
            const { down, up } = await HALVES[by]!(page, (CHANGES[name] ?? OTHERS[name])!.element(view));
            await down();
            if (across === "the early view is drawn anew") await drawnAnew();
            else if (across === "the editor comes") await startEditor();
            else {
              open();
              await writable(page);
            }
            await settle(page);
            await up();
            // Longer than a late click may take. The page's own timers run in order, also on a busy machine.
            await page.evaluate(() => new Promise((resolve) => setTimeout(() => setTimeout(resolve, 400))));
            if (across === "the early view is drawn anew") await startEditor();
            await takeOver();
            open();
            await writable(page);
            await settle(page);
            if (await page.getByText(CHANGED).count()) found.push(`${name}: a message`);
            await (CHANGES[name] ? expectDocument(page, [name]) : OTHERS[name]!.done(page)).catch((error: Error) =>
              found.push(`${name}: ${error.message}`),
            );
          } finally {
            open();
            await context.close();
          }
        }
        expect(found).toEqual([]);
      }, 60_000);

/** The note as someone else has saved it by the time the document opens, and whether the pressed task still stands there. */
const SAVED: Record<string, [text: (note: string) => string, there: boolean]> = {
  "a paragraph above it": [(note) => note.replace("- [ ] Erste", "Neu davor.\n\n- [ ] Erste"), true],
  "another task right above it": [(note) => note.replace("- [ ] Erste", "- [ ] Neue Aufgabe\n- [ ] Erste"), true],
  "another text in its place": [(note) => note.replace("Erste Aufgabe", "Zweite Aufgabe"), false],
};
for (const [name, [saved, there]] of Object.entries(SAVED))
  test(`a task pressed early is done where it stands by then, or a message says so: ${name}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    try {
      const { preview, takeOver } = await openEarly(page, "press&page");
      await preview.locator('input[type="checkbox"]').first().click();
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = 1800;
      });
      serverState.snapshot = snapshot(saved(notes.press.text));
      await takeOver();
      await writable(page);
      if (!there) await page.getByText(CHANGED).first().waitFor();
      await settle(page);
      await scrollToTop(page);
      const tasks = await page.locator(".cm-line").evaluateAll((lines) =>
        lines.flatMap((line) => {
          const box = line.querySelector<HTMLInputElement>('input[type="checkbox"]');
          return box ? [`${line.textContent!.trim()}: ${box.checked}`] : [];
        }),
      );
      if (there) expect(tasks).toContain("Erste Aufgabe: true");
      expect(tasks.filter((task) => task.endsWith("true"))).toHaveLength(Number(there));
      expect((await page.getByText(CHANGED).count()) > 0).toBe(!there);
    } finally {
      await page.close();
    }
  }, 30_000);
