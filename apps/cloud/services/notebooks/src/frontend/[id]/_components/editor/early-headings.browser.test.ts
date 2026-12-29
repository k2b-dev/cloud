import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../../../packages/ui/test/browser";
import { startNotePage } from "../head/note-page.browser-fixture";
import { noteText, pointAt, WRITABLE } from "./early-typing.fixture";
import { settle, snapshot } from "./note-preview.browser-fixture";

let site: Awaited<ReturnType<typeof startNotePage>>;
let browser: Browser;
let address: string;
beforeAll(async () => {
  site = await startNotePage();
  address = site.serve({ text: given });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  site?.stop();
});

const PORT = ".notebook-document-surface .k2b-scroll-area";
const paragraph = "The crew keeps the paths free and tells the office about changes before leaving. ".repeat(6).trim();
const FIRST = "Everyone who helps is on the list.";
const HEADING = "### Rule 4";
const WEBKIT = process.env.TEST_BROWSER === "webkit";
const given = [
  "# Plan",
  FIRST,
  "## Tasks",
  "- [x] Book the stage\n- [ ] Order lanterns",
  "| Entry | Amount |\n| --- | --- |\n| Hall rent | 800 |",
  ...Array.from({ length: 6 }, (_, index) => [`### Rule ${index + 1}`, paragraph, paragraph]).flat(),
  "Everybody signs the rules before leaving.",
].join("\n\n");
/** What another person did with the note before it arrives. */
const NOTES = {
  "nobody changed": given,
  "with a change far away": given.replace("Everybody signs", "Everybody reads and signs"),
  "without the heading": given.replace(`${HEADING}\n\n`, ""),
};
type Saved = keyof typeof NOTES;

/**
 * The page of the note, whose document waits. `alive` lets the page's own code come, `read` the document, in which another
 * person may have written. Nothing reaches the server, so many pages can have the note open.
 */
const open = async (width: number) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 600,
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  await tab.routeWebSocket(/\/ws/, () => {});
  let alive = () => {};
  const code = new Promise<void>((done) => {
    alive = done;
  });
  await tab.route("**/harness.js", async (route) => {
    await code;
    await route.continue();
  });
  let read = (_: string) => {};
  const state = new Promise<string>((done) => {
    read = (text) => done(snapshot(text));
  });
  await tab.route("**/notes/note01/document*", async (route) => {
    const durable = { state: await state, cursor: null };
    await route.fulfill({ json: { generation: "0", mode: "current", historyIncomplete: false, locked: false, durable } });
  });
  await tab.goto(address, { waitUntil: "commit" });
  await tab.locator("#notebook-note-preview .nb-head").waitFor();
  await tab.waitForFunction(() => !!window.notebookEarlyInput);
  return {
    tab,
    alive: async () => {
      alive();
      await tab.locator(".cm-content").waitFor();
      await settled(tab);
    },
    read: async (note: string) => {
      read(note);
      await tab.locator(WRITABLE).waitFor();
      await settled(tab);
    },
    close: () => context.close(),
  };
};
const scrollTo = async (tab: Page, top: number) => {
  await tab.locator(PORT).evaluate((port, top) => port.scrollTo(0, top), top);
  await settled(tab);
};

/** Every way to a heading of a note on its page. `early`: also while the page's own code is still missing. */
const WAYS: Record<string, { width: number; early?: boolean; go: (tab: Page) => Promise<void> }> = {
  "an entry under the title": {
    width: 1440,
    early: true,
    go: (tab) => tab.locator(".nb-contents li button", { hasText: "Rule 4" }).click(),
  },
  "Enter on an entry under the title": {
    width: 1440,
    early: true,
    go: async (tab) => {
      await tab.locator(".nb-contents li button", { hasText: "Rule 4" }).focus();
      await tab.keyboard.press("Enter");
    },
  },
  "an entry of the list at the edge": {
    width: 1440,
    go: async (tab) => {
      await scrollTo(tab, 900);
      await tab.locator(".nb-strokes-lines").hover();
      await tab.locator('.nb-strokes button[data-nb-stroke-to="rule-4"]').click();
    },
  },
  "Enter on an entry at the edge": {
    width: 1440,
    go: async (tab) => {
      await scrollTo(tab, 900);
      await tab.locator(".nb-strokes-lines").focus();
      await tab.keyboard.press("ArrowDown");
      await tab.locator('.nb-strokes button[data-nb-stroke-to="rule-4"]').focus();
      await tab.keyboard.press("Enter");
    },
  },
  "a line at the edge": {
    width: 1440,
    go: async (tab) => {
      await scrollTo(tab, 900);
      const line = (await tab.locator('.nb-strokes [data-stroke="rule-4"]').boundingBox())!;
      await tab.mouse.click(line.x + line.width - 2, line.y + line.height / 2);
    },
  },
  "the contents in the bar": {
    width: 880,
    go: async (tab) => {
      await tab.locator(".nb-bar-contents button").first().click();
      await tab.locator(".nb-panel-contents button", { hasText: "Rule 4" }).click();
      await tab.locator(".nb-panel-contents").waitFor({ state: "detached" });
    },
  },
  "the contents in the bar of a phone": {
    width: 390,
    go: async (tab) => {
      await tab.locator(".nb-bar-contents button").first().tap();
      await tab.locator(".nb-panel-contents button", { hasText: "Rule 4" }).tap();
      await tab.locator(".nb-panel-contents").waitFor({ state: "detached" });
    },
  },
};
const MOMENTS = ["the early view", "an editor that takes no input yet", "the finished editor"] as const;

/** How far below the top edge the heading stands. */
const headingTop = (tab: Page) =>
  tab.evaluate((port) => {
    const row = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent?.endsWith("Rule 4"));
    return row ? row.getBoundingClientRect().top - document.querySelector(port)!.getBoundingClientRect().top : null;
  }, PORT);

/** Four at a time. */
const each = async <T>(cases: readonly T[], run: (one: T) => Promise<void>) => {
  const waiting = [...cases];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) await run(next);
    }),
  );
};
type Case = { way: string; moment: (typeof MOMENTS)[number]; saved: Saved; before: string; meanwhile: string };
const UNCHANGED = "nobody changed";
const CASES = Object.entries(WAYS).flatMap(([way, { early, width }]) =>
  MOMENTS.flatMap((moment, index) => {
    if (!index && !early) return [];
    const one = (saved: Saved, before: string, meanwhile: string): Case => ({ way, moment, saved, before, meanwhile });
    // On a phone the finished editor has no button for the contents while the person writes.
    if (index === 2) return width === 390 ? [] : [one(UNCHANGED, "VOR", "MIT")];
    const both = [one(UNCHANGED, "VOR", "MIT"), one("with a change far away", "VOR", "MIT")];
    if (!early) return both;
    return [
      ...both,
      one(UNCHANGED, "", ""),
      one("with a change far away", "", ""),
      one("without the heading", "", "MIT"),
      one("without the heading", "", ""),
    ];
  }),
);
/** What the note says in the end, with "RR" typed once it can be written in. */
const outcome = ({ way, saved, before, meanwhile }: Case) => {
  const note = NOTES[saved];
  // On a phone the button of the bar keeps the focus, so that no keyboard covers the heading.
  const letters = WAYS[way]!.width === 390 ? "" : `${meanwhile}RR`;
  if (saved === UNCHANGED) return note.replace(FIRST, before + FIRST).replace(HEADING, letters + HEADING);
  // A place in the text does not count in a note that someone changed: letters stand in paragraphs of their own.
  const noted = before ? note.replace(FIRST, `${before}\n\n${FIRST}`) : note;
  if (WAYS[way]!.width === 390) return noted;
  return meanwhile ? noted.replace(HEADING, `${HEADING}\n\n${letters}`) : noted.replace(HEADING, letters + HEADING);
};

const wrongAmong = async (cases: Case[]) => {
  const wrong: string[] = [];
  await each(cases, async (one) => {
    const { way, moment, saved, before, meanwhile } = one;
    const what = `${way}, ${moment}, ${saved}, "${before}" and "${meanwhile}"`;
    const { tab, alive, read, close } = await open(WAYS[way]!.width);
    try {
      if (moment !== MOMENTS[0]) await alive();
      if (moment === MOMENTS[2]) await read(NOTES[saved]);
      // In WebKit the fonts are never ready while the page's code is held back, and `settled` waits for them.
      await settle(tab);
      const { x, y } = await pointAt(tab, "", FIRST);
      await tab.mouse.click(x, y);
      await tab.keyboard.type(before);
      await WAYS[way]!.go(tab);
      await settle(tab);
      // settled: `settle` has waited for the fonts and five frames, also in WebKit, whose page still loads
      const chosen = await headingTop(tab);
      await tab.keyboard.type(meanwhile);
      if (moment === MOMENTS[0]) await alive();
      // The jump to the heading waits for the headings of the note.
      await tab.waitForTimeout(300);
      await settled(tab);
      const top = await headingTop(tab);
      if (moment !== MOMENTS[2]) await read(NOTES[saved]);
      // What goes in, and the drawing of it, has no sign of its own.
      await tab.waitForTimeout(300);
      await settled(tab);
      const now = await headingTop(tab);
      await tab.keyboard.type("RR");
      await settled(tab);
      const text = await noteText(tab);
      if (saved === "without the heading") {
        // No caret without letters; else a paragraph of their own, wherever the heading stood.
        if (text.replace("MITRR\n\n", "") !== NOTES[saved] || text.includes("RR") !== !!meanwhile)
          wrong.push(`${what}: ${text.slice(0, 400)}`);
        return;
      }
      if (text !== outcome(one)) wrong.push(`${what}: ${text.replaceAll(paragraph, "…")}`);
      if (top === null || now === null || Math.abs(now - top) > 1)
        wrong.push(`${what}: the heading went from ${chosen} and ${top} to ${now}`);
    } catch (error) {
      wrong.push(`${what}: ${(error as Error).message}`);
    } finally {
      await close();
    }
  });
  return wrong;
};

for (const moment of MOMENTS)
  test(`letters go to the heading that was chosen last, and the page stands still: ${moment}`, async () => {
    expect(await wrongAmong(CASES.filter((one) => one.moment === moment))).toEqual([]);
  }, 120_000);

/** Presses beside the text, and beside a table: with "RR" typed once the note can be written in. */
const BESIDE: Record<string, (tab: Page) => Locator> = {
  "Text style": (tab) => tab.getByRole("button", { name: /^Text style/ }),
  Edit: (tab) => tab.locator(".nb-edit"),
  "a task": (tab) => tab.locator("input.custom-list-task-marker"),
  "New note": (tab) => tab.getByRole("button", { name: "New note", exact: true }),
  "a panel of the sidebar": (tab) => tab.getByRole("button", { name: "Tags", exact: true }),
  "the title of the contents": (tab) => tab.locator(".nb-contents-head"),
  "Add cover": (tab) => tab.getByRole("button", { name: "Add cover" }),
  "+ Row": (tab) => tab.locator(".k2b-ste-addRow"),
};
test("letters after a press beside the text do what they do in the finished editor", async () => {
  const wrong: string[] = [];
  await each(Object.entries(BESIDE), async ([name, control]) => {
    const press = async (finished: boolean) => {
      const { tab, alive, read, close } = await open(1440);
      try {
        await alive();
        if (finished) await read(given);
        const { x, y } = await pointAt(tab, "", FIRST);
        await tab.mouse.click(x, y);
        await tab.keyboard.type("VOR");
        await control(tab).first().click();
        await settled(tab);
        if (!finished) await read(given);
        // A new row takes the caret a little later.
        await tab.waitForTimeout(300);
        const inNote = await tab.locator(":is(.cm-content, .k2b-ste-cell):focus").count();
        await tab.keyboard.type("RR");
        await settled(tab);
        return { inNote: !!inNote, text: await noteText(tab) };
      } catch (error) {
        return { inNote: false, text: (error as Error).message };
      } finally {
        await close();
      }
    };
    const [early, finished] = [await press(false), await press(true)];
    // After a press that takes the focus, WebKit leaves its selection in the finished editor and goes on writing there.
    const expected = finished.inNote ? finished.text : given.replace(FIRST, `VOR${FIRST}`);
    if (early.inNote !== finished.inNote || early.text !== expected || (!WEBKIT && finished.text !== expected))
      wrong.push(`${name}: ${early.inNote} ${early.text.slice(0, 500)} <> ${finished.inNote} ${finished.text.slice(0, 500)}`);
  });
  expect(wrong).toEqual([]);
}, 120_000);

/** The first heading in view and how far below the top edge it stands. */
const inView = (tab: Page, words?: string) =>
  tab.evaluate(
    ({ port, words }) => {
      const { top, bottom } = document.querySelector(port)!.getBoundingClientRect();
      for (const row of document.querySelectorAll(".cm-line")) {
        const text = row.textContent!.replace(/^#+ /, "");
        const at = row.getBoundingClientRect().top;
        if (words ? text === words : /^Rule \d$/.test(text) && at >= top && at < bottom - 40) return { text, top: at - top };
      }
      return null;
    },
    { port: PORT, words },
  );
const TO: Record<string, { widths: number[]; up?: boolean; go: (tab: Page, width: number, up: boolean) => Promise<unknown> }> = {
  "by the contents": {
    widths: [1440, 390],
    go: (tab, width) => WAYS[width === 390 ? "the contents in the bar of a phone" : "an entry under the title"]!.go(tab),
  },
  "by the lines at the edge": { widths: [1440], up: true, go: (tab) => WAYS["a line at the edge"]!.go(tab) },
  "by the wheel": {
    widths: [1440],
    up: true,
    go: async (tab, _, up) => {
      await tab.mouse.move(700, 450);
      await tab.mouse.wheel(0, up ? -900 : 1300);
    },
  },
  "by the scroll bar": { widths: [1440, 390], up: true, go: (tab, _, up) => scrollTo(tab, up ? 400 : 1300) },
};

const STILL = Object.entries(TO).flatMap(([way, { widths, up: both }]) =>
  widths.flatMap((width) =>
    (both ? [false, true] : [false]).flatMap((up) =>
      ["VOR", "VOR\nZWEI\nDREI"].flatMap((letters) =>
        (["nobody changed", "with a change far away"] as const).map((saved) => ({ way, width, up, letters, saved })),
      ),
    ),
  ),
);
test("the page stands still for a person who reads elsewhere when the letters they typed before go in", async () => {
  const wrong: string[] = [];
  await each(STILL, async ({ way, width, up, letters, saved }) => {
    const what = `${way}, ${width}px, ${up ? "above" : "below"} the letters ${JSON.stringify(letters)}, ${saved}`;
    const { tab, alive, read, close } = await open(width);
    try {
      await alive();
      if (up) await scrollTo(tab, 99_999);
      const { x, y } = await pointAt(tab, "", up ? "Everybody" : FIRST);
      await tab.mouse.click(x, y);
      await tab.keyboard.type(letters);
      await TO[way]!.go(tab, width, up);
      // The wheel scrolls smoothly.
      await tab.waitForTimeout(300);
      await settled(tab);
      const before = await inView(tab);
      await read(NOTES[saved]);
      // What goes in, and the drawing of it, has no sign of its own.
      await tab.waitForTimeout(300);
      await settled(tab);
      const after = before && (await inView(tab, before.text));
      if (!before || !after || Math.abs(after.top - before.top) > 1)
        wrong.push(`${what}: ${before?.text} went from ${before?.top} to ${after?.top}`);
      const text = await noteText(tab);
      if (!text.includes(letters)) wrong.push(`${what}: ${text.slice(0, 300)}`);
    } catch (error) {
      wrong.push(`${what}: ${(error as Error).message}`);
    } finally {
      await close();
    }
  });
  expect(wrong).toEqual([]);
}, 120_000);
