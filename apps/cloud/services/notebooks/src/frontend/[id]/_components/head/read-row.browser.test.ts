import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { WORKSPACE_EVENT } from "../sidebar/workspace-events";
import { NOTE_HEAD_EVENT } from "./head-events";
import { startNotePage } from "./note-page.browser-fixture";
import { atRest, READ_NOTE, READ_ROW, readRowPlaces, WRITTEN_BY_OTHERS, watchReadRow } from "./read-row.fixture";

// One person reads in the middle of a note while another one writes in it. What the page draws above the text for that, such
// as the contents, moves nothing the person reads (Book: book-page.browser.test.ts, the early view: note-preview.browser.test.ts).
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

const open = async (width: number, text: string) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: "light",
  });
  const tab = await context.newPage();
  // shorter than a test's own limit, so a step that hangs is named
  tab.setDefaultTimeout(20_000);
  await tab.goto(site.serve({ text }));
  await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
  await settled(tab);
  return { tab, close: () => context.close() };
};
/** Waits until the server has these words. */
const arrives = async (words: string) => {
  while (!site.text().includes(words)) await Bun.sleep(20);
};
const stopWriting = (tab: Page) => tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
const paragraph = "The crew keeps the paths free and tells the office about changes before leaving. ".repeat(6);

const PORT = ".notebook-document-surface .k2b-scroll-area";
/** Someone else writes, and this page has drawn it with the line and the contents under the title. */
const writtenByOthers = async (
  tab: Page,
  connected: boolean,
  change: (content: { toString(): string; insert(at: number, text: string): void; delete(at: number, length: number): void }) => void,
) => {
  const drawn = tab.evaluate(
    (type) => new Promise<void>((resolve) => window.addEventListener(type, () => resolve(), { once: true })),
    NOTE_HEAD_EVENT,
  );
  site.write(change);
  // Who has not written yet reads the text anew when the workspace says that the note changed.
  if (!connected)
    await tab.evaluate(async (type) => {
      const covers: Promise<void>[] = [];
      const event = { type: "note.updated", notebookId: "book01", note: { id: "note01" } };
      window.dispatchEvent(new CustomEvent(type, { detail: { cursor: null, event, cover: (cover: Promise<void>) => covers.push(cover) } }));
      // The list of notes beside the note reads itself anew, too, and this server has none.
      await Promise.allSettled(covers);
    }, WORKSPACE_EVENT);
  await drawn;
  await settled(tab);
};
/** The person writes one sign, which also connects their editor to the others. */
const writeFirst = async (tab: Page, words: string) => {
  await tab.locator(".cm-line", { hasText: words }).click();
  await tab.keyboard.press("End");
  await tab.keyboard.type("!");
  await arrives(`${words}!`);
  await atRest(tab);
  await settled(tab);
};
const readOn = async (tab: Page) => {
  await settled(tab);
  // The editor draws only what is near the screen, so the way there takes some steps.
  for (let step = 0; step < 4; step++) {
    await tab.evaluate(
      ({ port, words }) => {
        const page = document.querySelector(port)!;
        const row = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent === words);
        const middle = page.getBoundingClientRect().top + page.clientHeight / 2;
        if (row) page.scrollTop += row.getBoundingClientRect().top - middle;
        else page.scrollTop += 700;
      },
      { port: PORT, words: READ_ROW },
    );
    await settled(tab);
  }
  await atRest(tab);
  await settled(tab);
};

for (const width of [1440, 390])
  for (const person of ["never wrote", "wrote and left the text", "has the caret in the text", "has the caret out of view"] as const)
    test(`${width}: the row being read stays while somebody else writes headings, for a person who ${person}`, async () => {
      const { tab, close } = await open(width, READ_NOTE);
      try {
        await stopWriting(tab);
        if (person !== "never wrote") await writeFirst(tab, "Everyone who helps is on the list.");
        if (person === "wrote and left the text") await stopWriting(tab);
        await readOn(tab);
        if (person === "has the caret in the text") {
          await tab.locator(".cm-line", { hasText: READ_ROW }).click();
          await settled(tab);
          await atRest(tab);
          await settled(tab);
        }
        expect(await tab.evaluate(() => !!document.activeElement?.closest(".cm-content"))).toBe(person.startsWith("has"));
        await watchReadRow(tab, ".cm-line");
        await settled(tab);
        const [place] = await readRowPlaces(tab);
        const places: Record<string, number[]> = {};
        for (const { does, old, now } of WRITTEN_BY_OTHERS) {
          await writtenByOthers(tab, person !== "never wrote", (content) => {
            const text = content.toString();
            const at = typeof old === "string" ? text.indexOf(old) : text.length;
            if (typeof old === "string") content.delete(at, old.length);
            content.insert(at, now);
          });
          places[does] = await readRowPlaces(tab);
          expect(places[does]!.length).toBeGreaterThan(0);
        }
        // in no picture further from its place than the part of a pixel that a browser cuts off
        const moved = Object.entries(places).filter(([, tops]) => tops.some((top) => !(Math.abs(top - place!) <= 1)));
        expect({ place, moved }).toEqual({ place, moved: [] });
      } finally {
        await close();
      }
    }, 60_000);

test("a heading somebody else adds moves nobody back who has just gone to another place, and the contents in view grow downwards", async () => {
  const { tab, close } = await open(1440, READ_NOTE);
  try {
    await writeFirst(tab, "Everyone who helps is on the list.");
    await stopWriting(tab);
    const add = (words: string) =>
      writtenByOthers(tab, true, (content) => content.insert(content.toString().indexOf("## One"), `## ${words}\n\n`));
    const top = (words: string) =>
      tab.evaluate((words) => {
        const row = [...document.querySelectorAll(".cm-line, .nb-contents-head")].find((line) => line.textContent?.startsWith(words));
        return row && Math.round(row.getBoundingClientRect().top - document.querySelector(".k2b-scroll-area")!.getBoundingClientRect().top);
      }, words);
    // the contents stand at the top edge: they stay, and the text below them goes down
    await tab.locator(PORT).evaluate((port) => {
      port.scrollTop += document.querySelector(".nb-contents-head")!.getBoundingClientRect().top - port.getBoundingClientRect().top;
    });
    await atRest(tab);
    await settled(tab);
    const contents = await top("Contents");
    await add("Zero");
    expect(await top("Contents")).toBe(contents!);
    // a press on an entry, and right after it the others write: the heading stays where the press has brought it
    await tab.locator(".nb-contents li button", { hasText: "Three" }).click();
    await settled(tab);
    const jumped = await top("Three");
    expect(jumped).toBeWithin(-1, 80);
    await add("Early");
    expect(Math.abs((await top("Three"))! - jumped!)).toBeLessThanOrEqual(1);
  } finally {
    await close();
  }
}, 60_000);

test("of headings with nearly the same words, every list leads to the right one", async () => {
  const day = (name: string, part: number) => `## ${name}\n\nPart ${part}.\n\n${Array(8).fill(paragraph).join("\n\n")}`;
  const text = ["# Week", day("Day", 1), day("Day", 2), day("Day 1", 3), day("Evening", 4)].join("\n\n");
  for (const [width, list] of [
    [1440, ".cm-content .nb-contents"],
    [1440, ".nb-strokes"],
    [390, ".nb-panel-contents"],
  ] as const) {
    const { tab, close } = await open(width, text);
    try {
      await stopWriting(tab);
      await settled(tab);
      for (const [index, part] of [1, 2, 3, 4].entries()) {
        if (list === ".nb-strokes") {
          await tab.locator(PORT).evaluate((port) => port.scrollTo(0, 900));
          await settled(tab);
          await tab.locator(".nb-strokes-lines").focus();
          await tab.keyboard.press("ArrowDown");
        } else if (width === 390) await tab.locator(".nb-bar-contents button").first().click();
        else await tab.locator(PORT).evaluate((port) => port.scrollTo(0, 0));
        await tab.locator(`${list} li button`).nth(index).click();
        await tab.waitForFunction(
          ({ port, part }) => {
            const row = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent === `Part ${part}.`);
            const top = row && row.getBoundingClientRect().top - document.querySelector(port)!.getBoundingClientRect().top;
            return top !== undefined && top > 0 && top < 160;
          },
          { port: PORT, part },
        );
        await stopWriting(tab);
        await settled(tab);
      }
    } finally {
      await close();
    }
  }
}, 90_000);
