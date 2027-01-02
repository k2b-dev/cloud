import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContext, JSHandle, Locator, Page } from "playwright";
import { launchBrowser } from "../../../../../../../../../packages/ui/test/browser";
import { TOGGLE_RICH_MODE_EVENT } from "../detail/events";
import {
  CHANGED,
  CHANGES,
  expectDocument,
  expectSamePlace,
  holdDocument,
  names,
  OTHERS,
  openPage,
  plain,
  readingPlace,
  recordCopies,
  scrollToTop,
  writable,
} from "./early-press-moments.browser-fixture";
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

const MOMENTS = ["before the page's code runs", "while the editor loads", "while the document opens"] as const;
const MOVES = ["stays", "scrolls far", "uses a contents link"] as const;
for (const width of [1440, 390])
  for (const moment of MOMENTS)
    for (const move of MOVES)
      test(`every change is done once at its place: pressed ${moment}, the person ${move}, ${width}px`, async () => {
        const context: BrowserContext = await openPage(browser, width);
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
            // A new row counts as writing, and then the heading with the caret shows its Markdown. The other changes do not.
            const heading = await readingPlace(page, here.includes("+ Row") ? "## Ganz unten" : "Ganz unten");
            expect(heading?.below).toBeGreaterThanOrEqual(0);
            expect(heading?.below).toBeLessThan(1000);
          }
          // Nobody writes in a cell that the person does not see.
          if (move !== "stays") expect(await page.locator(".k2b-ste-field:focus").count()).toBe(0);
          expect(await page.getByText(CHANGED).count()).toBe(0);
          await expectDocument(page, here);
          expect(errors).toEqual([]);
        } finally {
          open();
          await context.close();
        }
      }, 40_000);

/** A block shows its source while the caret stands there, and the choice of a tag takes the caret away. */
const TOGETHER = {
  "a section, a copy and a tag": Object.values(OTHERS).slice(0, 3),
  "the source of a block": Object.values(OTHERS).slice(3, 4),
  "a comment": Object.values(OTHERS).slice(4, 5),
  "a tag": Object.values(OTHERS).slice(6, 7),
  "a tag in a table": Object.values(OTHERS).slice(7, 8),
};
for (const width of [1440, 390])
  for (const [moment, [what, pressed]] of MOMENTS.flatMap((moment) => Object.entries(TOGETHER).map((group) => [moment, group] as const)))
    test(`a press that leaves the text as it is comes too when the person scrolls far: ${what}, pressed ${moment}, ${width}px`, async () => {
      const context = await openPage(browser, width);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors = collectErrors(page);
      let open = () => {};
      try {
        await recordCopies(page);
        open = await holdDocument(page);
        const { preview, release, takeOver } = await openEarly(page, "press&page&comments&anew=wait");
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

/** The note as text, whatever of it is folded. */
const savedText = async (page: Page) => {
  await page.evaluate((type) => window.dispatchEvent(new CustomEvent(type)), TOGGLE_RICH_MODE_EVENT);
  await page.locator(".cm-line").filter({ hasText: "## Teil" }).waitFor();
  return (await page.locator(".cm-line").allTextContents()).map((line) => line.replace(/ +/g, " ").trim()).join("\n");
};
/** Opens this note; `press` acts in the early view or in the editor whose document waits for `open`. */
const openGiven = async (page: Page, text: string, moment: "in the early view" | "while the document opens") => {
  serverState.given = text;
  const open = await holdDocument(page);
  const { preview, takeOver } = await openEarly(page, "given&page");
  if (moment === "in the early view") return { view: preview, open, takeOver };
  await takeOver();
  await settle(page);
  return { view: page.locator(".cm-content"), open, takeOver: async () => {} };
};

const ROWS = ["| Stuhl | #offen |", "| Tisch | #offen |", "| Lampe | #offen |", "| Regal | #offen |"];
const ORDERS = ["# Bestellungen", "", "## Teil", "", "| Sache | Stand |", "| --- | --- |", ...ROWS, "", "Ende."].join("\n");
const NOTICE = ["# Hinweis", "", "## Teil", "", ":::info", "Erstens #offen", "Zweitens #offen", "Drittens #offen", ":::", "", "Ende."].join(
  "\n",
);
/** Equal tags in one block, the one that is pressed, and the note as someone else has saved it by the time it opens. */
const EQUALS: Record<
  string,
  { note: string; nth: number; saved: (note: string) => string; after: [before: string, after: string] | null }
> = {
  "nobody changed the table": { note: ORDERS, nth: 2, saved: (note) => note, after: ["| Lampe | #offen |", "| Lampe | |"] },
  "a row above it is new": {
    note: ORDERS,
    nth: 2,
    saved: (note) => note.replace("| Stuhl", "| Sofa | #offen |\n| Stuhl"),
    after: ["| Lampe | #offen |", "| Lampe | |"],
  },
  "a row above it is gone": {
    note: ORDERS,
    nth: 2,
    saved: (note) => note.replace(`${ROWS[0]}\n`, ""),
    after: ["| Lampe | #offen |", "| Lampe | |"],
  },
  // The menu goes with its tag.
  "its row is gone": { note: ORDERS, nth: 2, saved: (note) => note.replace(`${ROWS[2]}\n`, ""), after: null },
  "a line above it in a notice is new": {
    note: NOTICE,
    nth: 1,
    saved: (note) => note.replace("Erstens", "Vorab #offen\nErstens"),
    after: ["Zweitens #offen", "Zweitens"],
  },
};
for (const [what, { note, nth, saved, after }] of Object.entries(EQUALS))
  for (const moment of ["in the early view", "while the document opens"] as const)
    test(`"Remove tag" never takes another tag that says the same: ${what}, pressed ${moment}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.setDefaultTimeout(10_000);
      try {
        const { view, open, takeOver } = await openGiven(page, note, moment);
        await view.locator(".cm-tag").nth(nth).click();
        serverState.snapshot = snapshot(saved(note));
        await takeOver();
        open();
        await writable(page);
        await settle(page);
        const remove = page.getByRole("menuitem", { name: "Remove tag" });
        if (after) await remove.click();
        else expect(await remove.count()).toBe(0);
        await settle(page);
        const text = after ? saved(note).replace(...after) : saved(note);
        expect(plain(await savedText(page)).replace(/ +\n/g, "\n")).toBe(plain(text).replace(/ +\n/g, "\n"));
        expect(await page.getByText("Not carried out").count()).toBe(0);
      } finally {
        await page.close();
      }
    }, 30_000);

for (const what of ["a tag", "a tag in a table"] as const)
  for (const width of [1440, 390])
    test(`the menu of a tag opens also when the person goes into its line or cell before the editor is there: ${what}, ${width}px`, async () => {
      const context = await openPage(browser, width);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors = collectErrors(page);
      let open = () => {};
      try {
        open = await holdDocument(page);
        const { preview, takeOver } = await openEarly(page, "press&page");
        const press = (element: Locator) => (width === 390 ? element.tap() : element.click());
        await press(OTHERS[what]!.element(preview));
        const line = preview.locator('[data-line]:has-text("Ein Satz")');
        await press(what === "a tag" ? line : preview.locator(".k2b-ste-cell", { hasText: "Halle" }));
        await takeOver();
        open();
        await writable(page);
        await OTHERS[what]!.done(page);
        await expectDocument(page, []);
        expect(await page.getByText("Not carried out").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        open();
        await context.close();
      }
    }, 30_000);

test("the button that copies a result copies the one of its own row when a row above it is new", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10_000);
  const head = "# Zahlen\n\n## Teil\n\n| Ort | Zahl | Doppelt |\n| --- | --- | --- |\n";
  const rows = "| Halle | 1 | =Zahl * 2 |\n| Rampe | 5 | =Zahl * 2 |\n";
  let open = () => {};
  try {
    await recordCopies(page);
    const given = await openGiven(page, head + rows, "in the early view");
    open = given.open;
    // A change holds the other press back until the document has opened.
    await given.view.locator(".k2b-ste-addRow").click();
    await given.view.locator(".cm-notebook-formula-copy").nth(1).click();
    serverState.snapshot = snapshot(`${head}| Tor | 3 | =Zahl * 2 |\n${rows}`);
    await given.takeOver();
    open();
    await writable(page);
    await page.waitForFunction(() => (Reflect.get(window, "copied") as string[]).length > 0);
    expect(await page.evaluate(() => Reflect.get(window, "copied"))).toEqual(["10"]);
  } finally {
    open();
    await page.close();
  }
}, 30_000);

const SECTION = [
  "# Packen",
  "",
  "## Teil",
  "",
  "- [ ] Zelt",
  "",
  "Ein Satz mit #lager darin.",
  "",
  "| Ort | Zahl |",
  "| --- | --- |",
  "| Halle #tor | 1 |",
  "",
  "## Danach",
  "",
  "Ende.",
].join("\n");
const IN_SECTION: Record<string, [press: string, before: string, after: string]> = {
  "a task": ['input[type="checkbox"]', "- [ ] Zelt", "- [x] Zelt"],
  "+ Row": [".k2b-ste-addRow", "| Halle #tor | 1 |", "| Halle #tor | 1 |\n| | |"],
};
/** Keeps each element of `selector` that a click reaches: first the person's press, then what the program presses for it. */
const keepClicked = (page: Page, selector: string) =>
  page.evaluateHandle((selector) => {
    const clicked: HTMLElement[] = [];
    window.addEventListener(
      "click",
      ({ target }) => {
        const element = target instanceof Element ? target.closest<HTMLElement>(selector) : null;
        if (element) clicked.push(element);
      },
      true,
    );
    return clicked;
  }, selector);

/** What tells why a press brought a message, read in one go. The early view's own buttons never have an `onclick`. */
const atMessage = (page: Page, clicked: JSHandle<HTMLElement[]>) =>
  page.evaluate((clicked) => {
    const [pressed, ...repeated] = clicked;
    const state = (element: HTMLElement) => ({
      inPage: element.isConnected,
      disabled: element.matches(":disabled"),
      onclick: element.onclick !== null,
    });
    const focus = document.activeElement;
    return {
      messages: [...document.querySelectorAll<HTMLElement>("[data-k2b-toast]")].map((toast) => toast.innerText),
      focus: focus && {
        tag: focus.tagName,
        role: focus.getAttribute("role"),
        name: focus.getAttribute("aria-label") ?? focus.textContent?.slice(0, 80),
        inTable: focus.closest(".k2b-ste-table") !== null,
        inEditedCell: focus.closest(".k2b-ste-cell") !== null,
      },
      pressedByThePerson: pressed && state(pressed),
      pressedByTheProgram: repeated.map((element) => ({ sameElement: element === pressed, ...state(element) })),
    };
  }, clicked);

for (const moment of ["in the early view", "while the document opens"] as const)
  test(`every change is done in a section that the person folds after it, pressed ${moment}`, async () => {
    const found: string[] = [];
    for (const [name, [selector, before, after]] of Object.entries(IN_SECTION)) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      page.setDefaultTimeout(10_000);
      try {
        const { view, open, takeOver } = await openGiven(page, SECTION, moment);
        const clicked = await keepClicked(page, selector);
        await view.locator(selector).first().click();
        const pressedAt = performance.now();
        await view.locator('[data-line]:has-text("Teil"), .cm-line:has-text("Teil")').locator(".note-section-arrow").click();
        await takeOver();
        open();
        await writable(page);
        const writableAt = performance.now();
        await settle(page);
        if (await page.getByText("Not carried out").count()) {
          const seenAt = performance.now();
          const seen = await atMessage(page, clicked);
          const ms = { pressToWritable: Math.round(writableAt - pressedAt), writableToMessageSeen: Math.round(seenAt - writableAt) };
          found.push(`${name}: a message ${JSON.stringify({ ...seen, ms }, null, 2)}`);
        }
        if (await page.locator('.cm-content input[type="checkbox"]').count()) found.push(`${name}: the section is open`);
        await page.locator('.cm-line:has-text("Teil") .note-section-arrow').click();
        const text = plain(await savedText(page));
        if (text !== plain(SECTION.replace(before, after))) found.push(`${name}: ${text}`);
      } finally {
        await page.close();
      }
    }
    expect(found).toEqual([]);
  }, 60_000);

for (const width of [1440, 390])
  for (const scrolled of [0, 200])
    test(`nothing jumps after an early press while the server draws the contents again: scrolled ${scrolled}, ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      page.setDefaultTimeout(10_000);
      let answer = () => {};
      try {
        const { preview, takeOver } = await openEarly(page, "press&page");
        await preview.locator('input[type="checkbox"]').first().click();
        await preview.locator(".k2b-scroll-area").evaluate((port, top) => {
          port.scrollTop = top;
        }, scrolled);
        await settle(page);
        const place = await readingPlace(page, "Ein Satz mit #lager darin.");
        const asked = new Promise<void>((resolve) => {
          void page.route("**/block-preview", async (route) => {
            resolve();
            await new Promise<void>((done) => {
              answer = done;
            });
            await route.continue();
          });
        });
        await takeOver();
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.cm-content input[type="checkbox"]')?.checked);
        await expectSamePlace(page, place);
        await asked;
        await settle(page);
        await expectSamePlace(page, place);
        const answered = page.waitForResponse("**/block-preview");
        answer();
        await answered;
        await settle(page);
        await expectSamePlace(page, place);
      } finally {
        answer();
        await page.close();
      }
    }, 30_000);

test("a press on a drawn block is not lost when the server brings another drawing in the middle of it", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10_000);
  let answer = () => {};
  try {
    const { preview, takeOver } = await openEarly(page, "press&page");
    await preview.locator('input[type="checkbox"]').first().click();
    const asked = new Promise<void>((resolve) => {
      void page.route("**/block-preview", async (route) => {
        const response = await route.fetch();
        resolve();
        await new Promise<void>((done) => {
          answer = done;
        });
        const drawn: { blocks: { html: string }[] } = await response.json();
        for (const block of drawn.blocks) block.html = block.html.replaceAll("Lange Liste", "Kurze Liste");
        await route.fulfill({ response, json: drawn });
      });
    });
    await takeOver();
    await asked;
    const contents = page.locator(".cm-query-block-widget");
    await contents.getByRole("button", { name: "Show source" }).hover();
    await page.mouse.down();
    const answered = page.waitForResponse("**/block-preview");
    answer();
    await answered;
    await settle(page);
    expect(await contents.getByText("Lange Liste").count()).toBe(1);
    await page.mouse.up();
    await page.locator(".cm-line").filter({ hasText: ":::toc" }).waitFor();
    // With the caret somewhere else, the block shows the new drawing.
    await page.locator(".cm-line").filter({ hasText: "Ein Satz mit" }).click();
    await contents.getByText("Kurze Liste").waitFor();
  } finally {
    answer();
    await page.close();
  }
}, 30_000);

const TAGS = "#open #home";
const TAG_LINES = [
  "# Plan",
  "",
  "- [ ] Zelt",
  "",
  TAGS,
  TAGS,
  "",
  ...Array.from({ length: 80 }, (_, index) => `Absatz ${index + 1} im Text.\n`),
].join("\n");
/** What another person does with two equal lines while a press on "+ Tag" of the first one waits for its row. */
const BESIDE_EQUALS: Record<string, { change: (text: { delete: (at: number, length: number) => void }) => void; there: boolean }> = {
  "the pressed line goes": { change: (text) => text.delete(TAG_LINES.indexOf(TAGS), TAGS.length + 1), there: false },
  "a stretch goes that begins in the pressed line": {
    change: (text) => text.delete(TAG_LINES.indexOf(TAGS) + 5, TAGS.length + 1),
    there: false,
  },
  "the line below goes": { change: (text) => text.delete(TAG_LINES.indexOf(TAGS) + TAGS.length, TAGS.length + 1), there: true },
};
for (const [what, { change, there }] of Object.entries(BESIDE_EQUALS))
  test(`the choice of one more tag never opens at an equal line beside its own: ${what}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10_000);
    try {
      serverState.given = TAG_LINES;
      const { preview, takeOver } = await openEarly(page, "given&page");
      // The task makes the editor connect, as any change does.
      await preview.locator('input[type="checkbox"]').first().click();
      await preview.locator(".cm-tag-add").first().click();
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = 1500;
      });
      await takeOver();
      await writable(page);
      await settle(page);
      serverState.someoneEdits(change);
      if (!there) await page.getByText("Not carried out").first().waitFor();
      await settle(page);
      await scrollToTop(page);
      if (there) await page.locator(".nb-tag-picker").waitFor();
      await settle(page);
      expect(await page.locator(".cm-line").filter({ hasText: "#open" }).count()).toBe(1);
      expect(await page.locator(".nb-tag-picker").count()).toBe(Number(there));
      expect((await page.getByText("Not carried out").count()) > 0).toBe(!there);
    } finally {
      await page.close();
    }
  }, 30_000);

for (const [what, goesOn] of [
  ["the person scrolls back", false],
  ["the person does something else first", true],
] as const)
  test(`the choice of one more tag waits for its row and is never dropped without a word: ${what}`, async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10_000);
    try {
      const { preview, takeOver } = await openEarly(page, "press&page");
      await OTHERS["the button for one more tag"]!.element(preview).click();
      await preview.locator(".k2b-scroll-area").evaluate((port) => {
        port.scrollTop = 1800;
      });
      await takeOver();
      await writable(page);
      await settle(page);
      if (goesOn) {
        await page.locator(".cm-line").filter({ hasText: "vor dem Ende" }).nth(20).click();
        await page.locator("[data-k2b-toast-container]").getByText("Not carried out").waitFor();
        await scrollToTop(page);
        expect(await page.locator(".nb-tag-picker").count()).toBe(0);
      } else {
        // As a finger that scrolls: it goes down, and no click follows. In WebKit one turn of the wheel can end before the
        // top, where the row is still out of sight and the choice rightly waits, so the person goes on to the top.
        await page.mouse.move(700, 500);
        const port = page.locator(".k2b-scroll-area").filter({ has: page.locator(".cm-content") });
        const picker = page.locator(".nb-tag-picker");
        do {
          await page.mouse.wheel(0, -4000);
          await settle(page);
        } while ((await picker.count()) === 0 && (await port.evaluate(({ scrollTop }) => scrollTop)) > 0);
        await picker.waitFor();
        expect(await page.getByText("Not carried out").count()).toBe(0);
      }
    } finally {
      await page.close();
    }
  }, 30_000);
