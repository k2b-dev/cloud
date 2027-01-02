import { expect } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { TOGGLE_RICH_MODE_EVENT } from "../detail/events";
import { comments, notes, settle } from "./note-preview.browser-fixture";

// What early-press-moments.browser.test.ts and early-press-moments-halves.browser.test.ts share: what a person can press
// in a note that is still opening, and how the note looks once that was done exactly once.

/** Everything whose press changes the note, and what the text says once it was done exactly once. */
export const CHANGES: Record<string, { element: (view: Locator) => Locator; before: string; after: string }> = {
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
export const names = Object.keys(CHANGES);
/** Markdown mode lines a table up and shows its results behind the formulas. */
export const plain = (text: string) =>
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
export const CHANGED = "The note changed here while it was opening.";

/** Holds the document of the note until `open`. */
export const holdDocument = async (page: Page) => {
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
export const writable = (page: Page) => page.locator('.cm-content[contenteditable="true"]').waitFor();

type Place = { text: string; below: number; rows: string };
/** The first paragraph below the top edge, or the one that says `text`, and its distance from there. */
export const readingPlace = (page: Page, text?: string): Promise<Place | null> =>
  // settled: the callers have waited for the frames after the last change, and the place at this moment is the subject.
  page.evaluate(async (text) => {
    // As painted: the contents may be drawn anew at any time, and the note makes up for it before the next paint.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
    const port = [...document.querySelectorAll(".k2b-scroll-area")].find((port) => port.querySelector(".cm-content, [data-line]"))!;
    const edge = port.getBoundingClientRect().top;
    const row = [...port.querySelectorAll(".cm-line, .notebook-note-preview__line")].find((row) =>
      text === undefined ? row.getBoundingClientRect().top >= edge && row.textContent!.trim() : row.textContent === text,
    );
    if (!row) return null;
    const rows = [...port.querySelectorAll(".cm-content > *, [data-line]")].map((row) => {
      const { top, height } = row.getBoundingClientRect();
      return `${(top - edge).toFixed(3)} +${height.toFixed(3)} ${row.className.slice(0, 40)} ${row.textContent!.slice(0, 24)}`;
    });
    return {
      text: row.textContent!,
      below: row.getBoundingClientRect().top - edge,
      rows: [`scrolled ${port.scrollTop}, edge ${edge}`, ...rows, ...(globalThis as unknown as { moves: string[] }).moves.slice(-60)].join(
        "\n",
      ),
    };
  }, text);
export const expectSamePlace = async (page: Page, before: Place | null) => {
  const now = await readingPlace(page, before!.text);
  expect(now).toMatchObject({ text: before!.text, below: expect.any(Number) });
  expect(Math.abs(now!.below - before!.below), `before:\n${before!.rows}\nnow:\n${now!.rows}`).toBeLessThanOrEqual(1);
};

/** Scrolls to the top as a person does: the note then no longer keeps the place where they read. */
export const scrollToTop = async (page: Page) => {
  await page.evaluate(() => {
    window.dispatchEvent(new Event("wheel"));
    document.querySelector(".cm-content")!.closest(".k2b-scroll-area")!.scrollTo(0, 0);
  });
  await settle(page);
};

/** The document itself: its beginning in Markdown, and that the formatted note shows the same. */
export const expectDocument = async (page: Page, pressed: string[]) => {
  await scrollToTop(page);
  const task = page.locator('.cm-content input[type="checkbox"]').first();
  expect(await task.isChecked()).toBe(pressed.includes("a task"));
  await page.evaluate((type) => window.dispatchEvent(new CustomEvent(type)), TOGGLE_RICH_MODE_EVENT);
  await page.locator(".cm-line").filter({ hasText: "# Drücken" }).waitFor();
  await scrollToTop(page);
  const shown = (await page.locator(".cm-line").allTextContents()).join("\n");
  expect(plain(shown)).toBe(plain(textAfter(pressed)));
};

export const openPage = async (browser: Browser, width: number) => {
  const context = await browser.newContext(
    width === 390
      ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" }
      : { viewport: { width, height: 1000 }, reducedMotion: "reduce" },
  );
  await context.addInitScript(recordMoves);
  return context;
};
/** Records how the rows move, for the message of a failed comparison. */
const recordMoves = () => {
  const moves: string[] = [];
  (globalThis as unknown as { moves: string[] }).moves = moves;
  const own = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
  const where = () => {
    const port = [...document.querySelectorAll(".k2b-scroll-area")].find((port) => port.querySelector(".cm-content, [data-line]"));
    if (!port) return "";
    const edge = port.getBoundingClientRect().top;
    const rows = [...port.querySelectorAll(".cm-line, .notebook-note-preview__line")];
    const row = rows.find((row) => row.getBoundingClientRect().top >= edge && row.textContent!.startsWith("Absatz"));
    const content = port.querySelector(".cm-content")?.getBoundingClientRect();
    return `at ${own.get!.call(port)}: ${row?.textContent!.slice(0, 10)} ${((row?.getBoundingClientRect().top ?? 0) - edge).toFixed(3)}, content ${((content?.top ?? 0) - edge).toFixed(3)} +${content?.height.toFixed(3)}, ${rows.length} rows from ${rows[0]?.textContent!.slice(0, 10)}`;
  };
  Object.defineProperty(Element.prototype, "scrollTop", {
    ...own,
    set(this: Element, value: number) {
      const before = own.get!.call(this);
      own.set!.call(this, value);
      const from = new Error()
        .stack!.split("\n")
        .slice(1, 6)
        .map((line) => line.trim().replace(/^at /, "").split(/[ (@]/)[0]);
      if (this.matches(".k2b-scroll-area"))
        moves.push(`${performance.now().toFixed(0)} set ${before} to ${value} by ${from.join(" < ")}; ${where()}`);
    },
  });
  let last = "";
  const look = () => {
    const now = where();
    if (now !== last) moves.push(`${performance.now().toFixed(0)} frame ${now}`);
    last = now;
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};

/** What a person can press besides, and what stands there once it was done exactly once. */
export const OTHERS: Record<string, { element: (view: Locator) => Locator; done: (page: Page) => Promise<unknown> }> = {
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
  "a passage with a comment": {
    element: (view) => view.locator(".cm-annotation"),
    done: (page) => page.locator(`[data-annotation-card="${comments.passage}"][data-active]`).waitFor(),
  },
  "the dot of a comment": {
    element: (view) => view.locator(".cm-annotation-orphan"),
    done: (page) => page.locator(`[data-annotation-card="${comments.dot}"][data-active]`).waitFor(),
  },
};
export const recordCopies = (page: Page) =>
  page.addInitScript(() => {
    const copied: string[] = [];
    Reflect.set(window, "copied", copied);
    const writeText = async (text: string) => void copied.push(text);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  });
