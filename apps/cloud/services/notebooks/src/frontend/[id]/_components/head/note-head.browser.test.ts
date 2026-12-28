import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { NOTE_HEAD_EVENT } from "./head-events";
import { NOW, type NotePage, startNotePage } from "./note-page.browser-fixture";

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

/** The page's clock starts at the pinned time and runs; its timers and animation frames stay the browser's own. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

const paragraph = "The crew keeps the paths free and tells the office about changes before leaving. ".repeat(6);
const text = [
  "# Plan",
  "",
  "Everyone who helps is on the list.",
  "",
  "## Tasks",
  "",
  "- [x] Book the stage",
  "- [ ] Ask the harbour office",
  "- [ ] Order lanterns",
  "",
  "## Site",
  "",
  "![Plan](attach://File01)",
  "",
  ...Array.from({ length: 8 }, (_, index) => ["", `### Rule ${index + 1}`, "", paragraph, "", paragraph]).flat(),
  "",
  "Everybody signs the rules before leaving.",
].join("\n");
const ada = { kind: "user" as const, id: "u-ada", displayName: "Ada Renz", avatarHash: null };
const plan: NotePage = {
  text,
  head: {
    noteAuthors: { createdBy: ada, lastEditedBy: ada },
    updatedAt: "2026-11-20T10:30:00.000Z",
    initialActivity: {
      data: [{ id: "a1", actor: ada, action: "note.edited", metadata: {}, occurrenceCount: 1, lastOccurredAt: "2026-11-20T10:30:00.000Z" }],
      nextCursor: null,
    },
    versions: { items: [{ id: "v1", createdAt: "2026-11-20T09:00:00.000Z", contributors: [ada] }], total: 7 },
  },
};

/** Waits until the server has these words. */
const arrives = async (words: string) => {
  while (!site.text().includes(words)) await Bun.sleep(20);
};

/** `settled` for a page that still loads: WebKit resolves `document.fonts.ready` only once the page has loaded. */
const drawn = (tab: Page) =>
  tab.evaluate(async () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    while (document.fonts.status !== "loaded") await frame();
    for (let index = 0; index < 5; index++) await frame();
  });

const open = async (width: number, page: NotePage, options: { script?: boolean; held?: boolean; touch?: boolean } = {}) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: options.touch ?? width < 600,
    javaScriptEnabled: options.script ?? true,
    colorScheme: "light",
  });
  const tab = await context.newPage();
  // shorter than a test's own limit, so a step that hangs is named
  tab.setDefaultTimeout(20_000);
  const errors = pageErrors(tab);
  await tab.addInitScript(pinPageClock, Date.parse(NOW));
  let release = () => {};
  if (options.held) {
    const gate = new Promise<void>((done) => {
      release = done;
    });
    await tab.route("**/harness.js", async (route) => {
      await gate;
      await route.continue();
    });
  }
  const address = site.serve(page);
  await tab.goto(address, { waitUntil: options.held ? "commit" : "load" });
  // an empty note has nothing under its title yet
  const ready = () => tab.locator(`.cm-content${page.as ? "" : '[contenteditable="true"]'}${page.text ? " .nb-head" : ""}`).waitFor();
  if (!options.held && options.script !== false) {
    await ready();
    await settled(tab);
  }
  return { tab, errors, release, ready, address, close: () => context.close() };
};
const part = (tab: Page, name: string) => tab.locator(`.nb-head [data-nb-part="${name}"]`);
const panel = (tab: Page) => tab.locator(".nb-panel:not(.nb-panel-contents)");
/** A phone's bar has the tools for writing while the caret stands in the text; nobody writes yet. */
const stopWriting = (tab: Page) => tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

for (const width of [1440, 880, 390])
  test(`${width}: the line and the contents stand in the first HTML and do not move when the editor takes over`, async () => {
    const { tab, errors, release, ready, close } = await open(width, plan, { held: true });
    try {
      await tab.locator("#notebook-note-preview .nb-head").waitFor();
      await drawn(tab);
      const boxes = () =>
        tab.evaluate(() =>
          [...document.querySelectorAll(".nb-head, .nb-part, .nb-contents, .nb-contents li")].map((element) => {
            const { left, top, width, height } = element.getBoundingClientRect();
            return [left, top, width, height];
          }),
        );
      const before = await boxes();
      release();
      await ready();
      await settled(tab);
      const after = await boxes();
      expect(after).toHaveLength(before.length);
      before.forEach((box, index) => box.forEach((value, side) => expect(Math.abs(after[index]![side]! - value)).toBeLessThanOrEqual(1)));
      expect(await tab.locator(".nb-title-meta .nb-part").allInnerTexts()).toEqual([expect.stringContaining("Ada Renz · last changed")]);
      // from three headings on; a page of up to 880 px has them in the bar at the bottom instead
      await tab.locator(".nb-contents").waitFor({ state: width > 880 ? "visible" : "hidden" });
      await stopWriting(tab);
      await tab
        .locator(".nb-bar-contents button")
        .first()
        .waitFor({ state: width <= 880 ? "visible" : "hidden" });
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      release();
      await close();
    }
  }, 60_000);

test("text ends at 820 px, tables and charts use the room the note has, and nobody is asked for a width", async () => {
  const table = `| ${Array.from({ length: 9 }, (_, index) => `Column ${index + 1}`).join(" | ")} |\n| ${Array(9).fill("---").join(" | ")} |\n| ${Array(9).fill("A longer entry of the plan").join(" | ")} |`;
  const chart = ":::chart\ntype: bar\ntitle: Cost\ncolumns: [Area, Cost]\nrows:\n  - [Stages, 42]\nx: Area\ny: Cost\n:::";
  const { tab, close } = await open(1800, {
    ...plan,
    text: `# Plan\n\n${paragraph}\n\n${table}\n\n${chart}\n\n- ${paragraph}\n\n> ${paragraph}\n\nEnd`,
  });
  try {
    await tab.locator(".cm-query-block-widget .notebook-book-chart__viewport").waitFor();
    const measured = await tab.evaluate(() => {
      const surface = document.querySelector(".notebook-document-surface")!.getBoundingClientRect();
      const lines = [...document.querySelectorAll(".cm-content > .cm-line")].map((line) => line.getBoundingClientRect());
      const grid = document.querySelector(".k2b-ste-table")!.getBoundingClientRect();
      const block = document.querySelector(".cm-query-block-widget")!.getBoundingClientRect();
      const drawing = document.querySelector(".cm-query-block-widget .notebook-book-chart__viewport")!.getBoundingClientRect();
      return {
        widest: Math.max(...lines.map((line) => line.width)),
        left: lines[0]!.left - surface.left,
        grid: grid.width,
        room: surface.right - grid.right,
        chart: surface.right - block.right,
        beside: [drawing.left - block.left, block.right - drawing.right],
      };
    });
    expect(measured.widest).toBe(820);
    expect(measured.left).toBe(48);
    expect(measured.grid).toBeGreaterThan(1200);
    expect(measured.room).toBeGreaterThanOrEqual(16);
    expect(measured.chart).toBe(48);
    // the drawing ends inside its frame, as far from it as it begins
    expect(measured.beside).toEqual([9, 9]);
  } finally {
    await close();
  }
}, 60_000);

for (const width of [1440, 390])
  test(`${width}: the last change opens its panel at once, and Escape gives the focus back to it`, async () => {
    const { tab, errors, close } = await open(width, plan);
    try {
      await part(tab, "change").focus();
      await tab.keyboard.press("Enter");
      await panel(tab).waitFor();
      for (const words of ["7 versions", "All versions", "Ada Renz", "Created"]) expect(await panel(tab).innerText()).toContain(words);
      expect(await part(tab, "change").getAttribute("aria-expanded")).toBe("true");
      // the panel read the versions anew when it opened, and the focus is still in it
      while (!site.calls.some((call) => call.includes("/versions"))) await Bun.sleep(20);
      await settled(tab);
      expect(await tab.evaluate(() => !!document.activeElement?.closest('[data-k2-part="Popover"]'))).toBe(true);
      const inside = await tab.evaluate(() => {
        const box = document.querySelector(".nb-panel")!.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth;
      });
      expect(inside).toBe(true);
      await tab.keyboard.press("Escape");
      await panel(tab).waitFor({ state: "hidden" });
      await tab.waitForFunction(() => (document.activeElement as HTMLElement).dataset.nbPart === "change");
      // the focus under the title is no writing: a phone's bar keeps its page half
      if (width === 390) await tab.locator(".nb-bar-contents button").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("a press before the editor has loaded opens the panel, and it stays open when the editor takes over", async () => {
  const { tab, errors, release, ready, close } = await open(1440, plan, { held: true });
  try {
    await part(tab, "change").waitFor();
    await part(tab, "change").click();
    release();
    await panel(tab).waitFor();
    await ready();
    await settled(tab);
    expect(await panel(tab).innerText()).toContain("All versions");
    expect(await tab.locator('.cm-content [data-nb-part="change"]').getAttribute("aria-expanded")).toBe("true");
    await tab.keyboard.press("Escape");
    await panel(tab).waitFor({ state: "hidden" });
    await tab.waitForFunction(() => !!document.activeElement?.matches('.cm-content [data-nb-part="change"]'));
    expect(errors).toEqual([]);
  } finally {
    release();
    await close();
  }
}, 60_000);

/** Holds back the text the editor writes in; its code comes on its own. */
const holdText = async (tab: Page) => {
  let answer = () => {};
  const later = new Promise<void>((done) => {
    answer = done;
  });
  await tab.route(
    (url) => url.pathname.endsWith("/notes/note01/document"),
    async (route) => {
      await later;
      await route.continue();
    },
  );
  return answer;
};
/** How far a line of the text stands below the upper edge of the note. */
const below = async (tab: Page, words: string) => {
  const line = await tab.locator(".cm-line", { hasText: words }).boundingBox();
  const port = await tab.locator(".notebook-document-surface .k2b-scroll-area").boundingBox();
  return line!.y - port!.y;
};

test("two tasks checked in the text before the note is ready are both checked", async () => {
  const { tab, release, ready, close } = await open(1440, plan, { held: true });
  try {
    for (const name of ["Ask the harbour office", "Order lanterns"])
      await tab.locator("#notebook-note-preview .notebook-note-preview__line", { hasText: name }).locator("input[type=checkbox]").click();
    release();
    await ready();
    await arrives("- [x] Ask the harbour office\n- [x] Order lanterns");
  } finally {
    release();
    await close();
  }
}, 60_000);

for (const early of [false, true])
  test(`a heading pressed ${early ? "in the first view" : "before the note can be written"} stays in view once it can`, async () => {
    const { tab, release, close } = await open(1440, plan, { held: true });
    const answer = await holdText(tab);
    try {
      const entry = (root: string) => tab.locator(`${root} .nb-contents button`, { hasText: "Rule 5" });
      await entry("#notebook-note-preview").waitFor();
      if (early) await entry("#notebook-note-preview").click();
      release();
      if (!early) await entry(".cm-content").click();
      await tab.locator(".cm-line", { hasText: "Rule 5" }).waitFor();
      await settled(tab);
      const before = await below(tab, "Rule 5");
      expect(before).toBeLessThan(80);
      answer();
      await tab.locator('.cm-content[contenteditable="true"]:focus').waitFor();
      await settled(tab);
      expect(Math.abs((await below(tab, "Rule 5")) - before)).toBeLessThanOrEqual(1);
      // writing goes on at the heading
      await tab.keyboard.press("End");
      await tab.keyboard.type(" and more");
      await arrives("### Rule 5 and more");
    } finally {
      release();
      answer();
      await close();
    }
  }, 60_000);

test("tasks, a heading and the contents pressed in the first view each count, and the note stays at the heading", async () => {
  const { tab, release, close } = await open(1440, plan, { held: true });
  const answer = await holdText(tab);
  try {
    const early = tab.locator("#notebook-note-preview");
    for (const name of ["Ask the harbour office", "Order lanterns"])
      await early.locator(".notebook-note-preview__line", { hasText: name }).locator("input[type=checkbox]").click();
    await early.locator(".nb-contents button", { hasText: "Rule 5" }).click();
    // nothing has happened yet, so the second press on the same button asks for the same thing
    for (const _ of [1, 2]) await early.locator("[data-nb-contents]").click();
    release();
    await tab.locator(".cm-line", { hasText: "Rule 5" }).waitFor();
    await settled(tab);
    const before = await below(tab, "Rule 5");
    expect(before).toBeLessThan(80);
    answer();
    await arrives("- [x] Ask the harbour office\n- [x] Order lanterns");
    await settled(tab);
    expect(Math.abs((await below(tab, "Rule 5")) - before)).toBeLessThanOrEqual(1);
    await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 0));
    expect(await tab.locator(".cm-content [data-nb-contents]").getAttribute("aria-expanded")).toBe("false");
  } finally {
    release();
    answer();
    await close();
  }
}, 60_000);

test("of the panel and a heading pressed in the first view the last one stays open", async () => {
  for (const last of ["heading", "panel"]) {
    const { tab, release, ready, close } = await open(1440, plan, { held: true });
    try {
      const early = tab.locator("#notebook-note-preview");
      const heading = early.locator(".nb-contents button", { hasText: "Tasks" });
      const line = early.locator('[data-nb-part="change"]');
      for (const press of last === "heading" ? [line, heading] : [line, heading, line]) await press.click();
      release();
      await ready();
      await settled(tab);
      expect(await panel(tab).count()).toBe(last === "panel" ? 1 : 0);
    } finally {
      release();
      await close();
    }
  }
}, 60_000);

for (const by of ["mouse", "finger"] as const)
  test(`a press on the contents that begins before the page's code runs and ends after it counts once: ${by}`, async () => {
    const { tab, release, ready, close } = await open(1440, plan, { held: true });
    try {
      const button = tab.locator("[data-nb-contents]");
      await button.waitFor();
      await drawn(tab);
      // settled: drawn() has waited for the fonts and the first frames, and the page's code that could move it is held
      const place = (await button.boundingBox())!;
      const [x, y] = [place.x + 20, place.y + place.height / 2];
      const finger = (types: string[]) =>
        tab.evaluate(
          ({ types, x, y }) => {
            for (const type of types)
              document.elementFromPoint(x, y)!.dispatchEvent(
                new PointerEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  isPrimary: true,
                  pointerType: "touch",
                  detail: Number(type === "click"),
                  clientX: x,
                  clientY: y,
                }),
              );
          },
          { types, x, y },
        );
      await tab.mouse.move(x, y);
      // settled: the button has not moved since its place was measured
      if (by === "finger") await finger(["pointerdown"]);
      else await tab.mouse.down();
      release();
      await tab.waitForFunction(() => window.notebookEarlyInput?.headAnswers);
      // settled: the finger goes up where it went down, on whatever stands there by then
      if (by === "finger") await finger(["pointerup", "click"]);
      else await tab.mouse.up();
      await ready();
      // a second answer to the same press would come within 300 ms
      await tab.waitForTimeout(400);
      expect(await tab.locator(".cm-content [data-nb-contents]").getAttribute("aria-expanded")).toBe("false");
      await tab.locator(".cm-content [data-nb-contents]").click();
      expect(await tab.locator(".cm-content [data-nb-contents]").getAttribute("aria-expanded")).toBe("true");
    } finally {
      release();
      await close();
    }
  }, 60_000);

test("a note scrolled before it can be written stays where it was scrolled to", async () => {
  const { tab, release, close } = await open(1440, plan, { held: true });
  const answer = await holdText(tab);
  try {
    release();
    await tab.locator(".cm-content .nb-head").waitFor();
    await settled(tab);
    const port = tab.locator(".notebook-document-surface .k2b-scroll-area");
    await port.evaluate((element) => element.scrollTo(0, 1500));
    await settled(tab);
    answer();
    await tab.locator('.cm-content[contenteditable="true"]:focus').waitFor();
    await settled(tab);
    expect(await port.evaluate((element) => element.scrollTop)).toBeGreaterThan(1400);
  } finally {
    release();
    answer();
    await close();
  }
}, 60_000);

test("a reader's press on the contents in the first view leads to the heading", async () => {
  const { tab, release, close } = await open(1440, { ...plan, as: "reader" }, { held: true });
  try {
    await tab.locator("#notebook-note-preview .nb-contents button", { hasText: "Rule 5" }).click();
    release();
    await tab.locator(".cm-line", { hasText: "Rule 5" }).waitFor();
    await settled(tab);
    expect(await below(tab, "Rule 5")).toBeLessThan(80);
  } finally {
    release();
    await close();
  }
}, 60_000);

test("a heading inside a folded section opens it", async () => {
  const { tab, close } = await open(1440, plan);
  try {
    const picture = tab.locator(".cm-image-widget img[src*='/attachments/File01/']");
    const heading = tab.locator(".cm-line.note-section-heading", { hasText: "Site" });
    await heading.hover();
    await heading.getByRole("button", { name: "Collapse section" }).click();
    await picture.waitFor({ state: "detached" });
    await tab.locator(".nb-contents button", { hasText: "Rule 2" }).click();
    await tab.locator(".cm-line", { hasText: "Rule 2" }).waitFor();
  } finally {
    await close();
  }
}, 60_000);

test("a tap on the lines at the edge opens the list, and a tap on an entry leads there", async () => {
  const { tab, close } = await open(1180, plan, { touch: true });
  try {
    await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 900));
    const strokes = tab.locator(".nb-strokes");
    await strokes.locator(".nb-strokes-lines").tap();
    await strokes.locator('button[data-nb-stroke-to="rule-7"]').tap();
    await strokes.locator("ul").waitFor({ state: "detached" });
    await tab.locator(".cm-line", { hasText: "Rule 7" }).waitFor();
    // a second tap on the lines closes the list again
    await strokes.locator(".nb-strokes-lines").tap();
    await strokes.locator("ul").waitFor();
    await strokes.locator(".nb-strokes-lines").tap();
    await strokes.locator("ul").waitFor({ state: "detached" });
  } finally {
    await close();
  }
}, 60_000);

test("out of view the contents become lines at the edge; a line and its entry mark each other, by pointer and by keyboard", async () => {
  const { tab, close } = await open(1440, plan);
  try {
    const strokes = tab.locator(".nb-strokes");
    expect(await strokes.count()).toBe(0);
    await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 900));
    await strokes.waitFor();
    expect(await strokes.locator("[data-stroke]").count()).toBe(10);
    const line = (await strokes.locator('[data-stroke="rule-6"]').boundingBox())!;
    await tab.mouse.move(line.x + line.width - 2, line.y + line.height / 2);
    await strokes.locator('button[data-nb-stroke-to="rule-6"][data-marked]').waitFor();
    await hoverInPlace(strokes.locator('button[data-nb-stroke-to="rule-3"]'));
    expect(await strokes.locator("[data-stroke][data-marked]").getAttribute("data-stroke")).toBe("rule-3");
    await strokes.locator('button[data-nb-stroke-to="rule-7"]').click();
    const heading = tab.locator(".cm-line", { hasText: "Rule 7" });
    await heading.waitFor();
    await settled(tab);
    const top = await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.getBoundingClientRect().top);
    expect(Math.abs((await heading.boundingBox())!.y - top)).toBeLessThan(80);
    await strokes.locator('[data-stroke="rule-7"][data-current]').waitFor();
    // the keyboard opens the same list, walks it and leaves it where it began
    await strokes.locator(".nb-strokes-lines").focus();
    await tab.keyboard.press("ArrowDown");
    await tab.waitForFunction(() => (document.activeElement as HTMLElement).dataset.nbStrokeTo === "rule-7");
    await tab.keyboard.press("ArrowUp");
    expect(await strokes.locator("[data-stroke][data-marked]").getAttribute("data-stroke")).toBe("rule-6");
    await tab.keyboard.press("Escape");
    expect(await strokes.locator("ul").count()).toBe(0);
    expect(await strokes.locator(".nb-strokes-lines").evaluate((button) => button === document.activeElement)).toBe(true);
  } finally {
    await close();
  }
}, 60_000);

test("the entry the keyboard chose stays marked while the mouse rests on the list", async () => {
  const { tab, close } = await open(1440, plan);
  try {
    const strokes = tab.locator(".nb-strokes");
    await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 900));
    await strokes.waitFor();
    await strokes.hover();
    await strokes.locator('button[data-nb-stroke-to="rule-7"]').click();
    await strokes.locator('[data-stroke="rule-7"][data-current]').waitFor();
    await strokes.locator("ul").waitFor({ state: "detached" });
    // both keys come before the browser notices that the list stands under the mouse now
    await strokes.locator(".nb-strokes-lines").evaluate((button) => {
      (button as HTMLElement).focus();
      for (const key of ["ArrowDown", "ArrowUp"])
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    await settled(tab);
    await tab.waitForTimeout(200);
    expect(await tab.evaluate(() => (document.activeElement as HTMLElement).dataset.nbStrokeTo)).toBe("rule-6");
    expect(await strokes.locator("[data-stroke][data-marked]").getAttribute("data-stroke")).toBe("rule-6");
  } finally {
    await close();
  }
}, 60_000);

test("contents in the text count as the contents: the lines at the edge come once they are out of view", async () => {
  const own = text.replace("## Tasks", ":::toc\n:::\n\n## Tasks");
  for (const page of [
    { ...plan, text: own },
    { ...plan, text: own, as: "reader" as const },
  ]) {
    const { tab, close } = await open(1440, page);
    try {
      const strokes = tab.locator(".nb-strokes");
      const toc = tab.locator(".cm-content .notebook-book-toc");
      await toc.waitFor();
      await settled(tab);
      expect(await tab.locator(".nb-contents").count()).toBe(0);
      expect(await strokes.count()).toBe(0);
      const port = tab.locator(".notebook-document-surface .k2b-scroll-area");
      await port.evaluate((element) => element.scrollTo(0, 1500));
      await strokes.waitFor();
      await port.evaluate((element) => element.scrollTo(0, 0));
      await strokes.waitFor({ state: "detached" });
    } finally {
      await close();
    }
  }
}, 60_000);

test("contents shown as an example in a code block leave the contents under the title", async () => {
  const example = text.replace("## Tasks", "```md\n:::toc\n:::\n```\n\n## Tasks");
  for (const page of [
    { ...plan, text: example },
    { ...plan, text: example, as: "reader" as const },
  ]) {
    const { tab, close } = await open(1440, page);
    try {
      await tab.locator(".cm-content .nb-contents").waitFor();
      await settled(tab);
      expect(await tab.locator(".cm-content .notebook-book-toc").count()).toBe(0);
      expect(await tab.locator(".nb-strokes").count()).toBe(0);
      const port = tab.locator(".notebook-document-surface .k2b-scroll-area");
      await port.evaluate((element) => element.scrollTo(0, 1500));
      await tab.locator(".nb-strokes").waitFor();
    } finally {
      await close();
    }
  }
}, 60_000);

for (const width of [880, 390])
  test(`${width}: the bar at the bottom opens the contents and leads to a heading`, async () => {
    const { tab, close } = await open(width, plan);
    try {
      await stopWriting(tab);
      await tab.locator(".nb-bar-contents button").first().click();
      await tab.locator(".nb-panel-contents button", { hasText: "Rule 5" }).click();
      await tab.waitForFunction(() => {
        const port = document.querySelector(".notebook-document-surface .k2b-scroll-area")!.getBoundingClientRect();
        const line = [...document.querySelectorAll(".cm-line")].find((row) => row.textContent?.includes("Rule 5"))?.getBoundingClientRect();
        return line !== undefined && line.top >= port.top && line.top < port.top + 80;
      });
      await tab.locator(".nb-panel-contents").waitFor({ state: "detached" });
      await tab.locator(".nb-strokes").waitFor({ state: "hidden" });
    } finally {
      await close();
    }
  }, 60_000);

test("the contents close and open in place, and a long list shows twelve headings first", async () => {
  const long = `# Plan\n\n${Array.from({ length: 20 }, (_, index) => `## Part ${index + 1}\n\nText.`).join("\n\n")}`;
  const { tab, close } = await open(1440, { ...plan, text: long });
  try {
    const contents = tab.locator(".nb-contents");
    expect(await contents.locator("li").count()).toBe(12);
    await contents.getByRole("button", { name: "8 more headings" }).click();
    expect(await contents.locator("li").count()).toBe(20);
    await contents.getByRole("button", { name: /^Contents/ }).click();
    expect(await contents.locator("li").count()).toBe(0);
    expect(await contents.getByRole("button", { name: /^Contents/ }).getAttribute("aria-expanded")).toBe("false");
    await tab.keyboard.press("Enter");
    expect(await contents.locator("li").count()).toBe(20);
  } finally {
    await close();
  }
}, 60_000);

test("a reader has the same line and contents without tools for writing", async () => {
  const { versions: _versions, ...head } = plan.head!;
  const { tab, errors, close } = await open(1440, { ...plan, head: { ...head, versions: null }, as: "reader" });
  try {
    await part(tab, "change").click();
    expect(await panel(tab).innerText()).toContain("Ada Renz");
    expect(await panel(tab).locator('a[href*="mode=versions"]').count()).toBe(0);
    expect(await tab.locator(".nb-contents li").count()).toBe(10);
    expect(site.calls.filter((call) => call.includes("/versions"))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a note without headings has only its last change, and headings written now bring the contents", async () => {
  const { tab, close } = await open(1440, { text: "# Plan\n\nText.", head: { noteAuthors: { createdBy: ada, lastEditedBy: ada } } });
  try {
    expect(await tab.locator(".nb-title-meta .nb-part").count()).toBe(1);
    expect(await tab.locator(".nb-contents").count()).toBe(0);
    // the contents come without moving the caret
    await tab.locator(".cm-line", { hasText: "Text." }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.type("\n\n## One\n\n## Two\n\n## Three");
    await tab.locator(".cm-content .nb-contents").waitFor();
    expect(await tab.locator(".nb-contents li .nb-nm").allInnerTexts()).toEqual(["One", "Two", "Three"]);
    await tab.keyboard.type(" days");
    while (!site.text().endsWith("## Three days")) await Bun.sleep(20);
  } finally {
    await close();
  }
}, 60_000);

test("activity that could not be read is asked for again, and older entries follow", async () => {
  const { tab, close } = await open(1440, { ...plan, head: { ...plan.head, initialActivity: null } });
  const entry = (id: string, name: string) => ({
    id,
    actor: { ...ada, displayName: name },
    action: "note.edited",
    metadata: {},
    occurrenceCount: 1,
    lastOccurredAt: "2026-11-20T10:30:00.000Z",
  });
  try {
    const asked: (string | null)[] = [];
    await tab.route("**/api/notebooks/overview/activity?*", (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      asked.push(cursor);
      if (asked.length === 1) return route.fulfill({ status: 503, json: { message: "Unavailable" } });
      return route.fulfill({
        json: cursor ? { data: [entry("a2", "Ben Falk")], nextCursor: null } : { data: [entry("a1", "Ada Renz")], nextCursor: "older" },
      });
    });
    await part(tab, "change").click();
    const retry = panel(tab).getByRole("button", { name: "Retry" });
    await retry.click();
    while (asked.length < 1) await Bun.sleep(20);
    await retry.click();
    await panel(tab).locator("section", { hasText: "Activity" }).getByText("Ada Renz").waitFor();
    await panel(tab).getByRole("button", { name: "Show older" }).click();
    await panel(tab).getByText("Ben Falk").waitFor();
    expect(asked).toContain("older");
    await panel(tab).getByRole("button", { name: "Show less" }).waitFor();
  } finally {
    await close();
  }
}, 60_000);

test("the line, its panel, the contents and the lines at the edge pass the accessibility rules", async () => {
  const axe = await Bun.file(
    Bun.resolveSync("axe-core/axe.min.js", new URL("../../../../../../../../../packages/ui/", import.meta.url).pathname),
  ).text();
  const { tab, close } = await open(1440, plan);
  try {
    await tab.addScriptTag({ content: axe });
    const violations = () =>
      tab.evaluate(async () => {
        const run = (
          window as unknown as {
            axe: { run: (context: unknown, options: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
          }
        ).axe.run;
        const result = await run(
          { include: [[".nb-head"], [".nb-panel"], [".nb-strokes"]].filter(([selector]) => document.querySelector(selector!)) },
          { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } },
        );
        return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
      });
    expect(await violations()).toEqual([]);
    // what a screen reader says for the line
    const about = tab.locator(".cm-content").getByRole("group", { name: "About this note" });
    expect(await about.getByRole("button", { name: /^Ada Renz · last changed/ }).count()).toBe(1);
    await part(tab, "change").click();
    await panel(tab).waitFor();
    await settled(tab);
    expect(await violations()).toEqual([]);
    await tab.keyboard.press("Escape");
    await panel(tab).waitFor({ state: "hidden" });
    await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 900));
    await tab.locator(".nb-strokes-lines").focus();
    await tab.locator(".nb-strokes ul").waitFor();
    expect(await violations()).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** The device is four times slower, where the browser can do that. */
const slow = async (tab: Page) => {
  if (browserName !== "chromium") return;
  const session = await tab.context().newCDPSession(tab);
  await session.send("Emulation.setCPUThrottlingRate", { rate: 4 });
};
const FIRST = "#notebook-note-preview";
const LIVE = ".cm-content";
const task = (tab: Page, root: string, name: string) =>
  tab.locator(`${root} :is(.cm-line, .notebook-note-preview__line)`, { hasText: name }).locator("input[type=checkbox]");
const HARBOUR = "Ask the harbour office";
const passage: Annotation = {
  id: "0b5a3f0e-6f0e-4d0b-9a53-5f1c1f1a0001",
  noteId: "note01",
  from: text.indexOf("Everyone"),
  to: text.indexOf("Everyone") + 8,
  orphan: false,
  startRel: "",
  endRel: "",
  restoreRevision: "0",
  quote: "Everyone",
  prefix: "",
  suffix: "",
  body: "Who exactly?",
  state: "open",
  stateBy: null,
  stateAt: null,
  stateVia: null,
  author: { kind: "user", id: "0b5a3f0e-6f0e-4d0b-9a53-5f1c1f1a0009", name: "Ben Falk", avatarHash: null },
  via: null,
  createdAt: "2026-11-20T09:00:00.000Z",
  editedAt: null,
  canEdit: false,
  canDelete: false,
  replies: [],
  repliesNextCursor: null,
  headingPath: [],
  acceptedOperationId: null,
  suggestion: null,
  suggestionState: null,
  suggestionStateBy: null,
  suggestionStateAt: null,
  suggestionStateVia: null,
};

/** What a person opens or begins while a task they checked still waits, and how it shows that it is still there. */
type Beside = {
  name: string;
  first?: boolean;
  open: (tab: Page, root: string) => Promise<unknown>;
  stands: (tab: Page) => Promise<boolean>;
};
const press = (tab: Page, element: ReturnType<Page["locator"]>) => (tab.viewportSize()!.width === 390 ? element.tap() : element.click());
const lastChange: Beside = {
  name: "the last change",
  first: true,
  open: (tab, root) => press(tab, tab.locator(`${root} [data-nb-part="change"]`)),
  stands: (tab) => panel(tab).isVisible(),
};
const BESIDE: Record<number, Beside[]> = {
  1440: [
    lastChange,
    {
      name: "a menu",
      open: (tab) => tab.getByRole("button", { name: "More actions" }).last().click(),
      stands: (tab) => tab.getByRole("menuitem").first().isVisible(),
    },
    {
      name: "a selection",
      // in the middle of the words; the row goes on to the right of them
      open: (tab) => tab.locator(`${LIVE} .cm-line`, { hasText: "is on the list" }).dblclick({ position: { x: 120, y: 12 } }),
      stands: (tab) => tab.evaluate(() => (getSelection()?.toString().trim().length ?? 0) > 1),
    },
    {
      name: "a comment",
      open: (tab) => tab.locator(`${LIVE} .cm-annotation`).click(),
      stands: (tab) => tab.locator(`[data-annotation-card="${passage.id}"][data-active]`).isVisible(),
    },
  ],
  390: [
    lastChange,
    {
      name: "the contents from the bar",
      open: (tab) => tab.locator(".nb-bar-contents button").first().tap(),
      stands: (tab) => tab.locator(".nb-panel-contents").isVisible(),
    },
  ],
};
for (const width of [1440, 390])
  for (const first of [true, false])
    test(`${width}: what is opened after a task was checked ${first ? "in the first view" : "before the note can be written"} stays open when the task is done`, async () => {
      for (const beside of BESIDE[width]!.filter((beside) => !first || beside.first)) {
        const { tab, errors, release, close } = await open(width, { ...plan, annotations: [passage] }, { held: true });
        const answer = await holdText(tab);
        try {
          const root = first ? FIRST : LIVE;
          await tab.locator(`${FIRST} .nb-head`).waitFor();
          await slow(tab);
          if (!first) {
            release();
            await tab.locator(`${LIVE} .nb-head`).waitFor();
            await settled(tab);
          }
          await press(tab, task(tab, root, HARBOUR));
          await beside.open(tab, root);
          release();
          for (let wait = 0; !(await beside.stands(tab)); wait++) {
            if (wait > 200) throw new Error(`${beside.name} did not open`);
            await Bun.sleep(50);
          }
          answer();
          await arrives(`- [x] ${HARBOUR}`);
          await tab.locator(`${LIVE}[contenteditable="true"]`).waitFor();
          await settled(tab);
          expect([beside.name, await beside.stands(tab)]).toEqual([beside.name, true]);
          expect(await task(tab, LIVE, HARBOUR).isChecked()).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          release();
          answer();
          await close();
        }
      }
    }, 120_000);

test("a task checked by keyboard in the first view keeps the focus when the editor comes, and every press counts once", async () => {
  for (const before of [0, 1, 2]) {
    const { tab, release, close } = await open(1440, plan, { held: true });
    const answer = await holdText(tab);
    const focused = (root: string) => task(tab, root, HARBOUR).evaluate((box) => box === document.activeElement);
    const marks = async (presses: number) => arrives(`- [${presses % 2 ? "x" : " "}] ${HARBOUR}`);
    try {
      await task(tab, FIRST, HARBOUR).focus();
      await slow(tab);
      if (before > 0) await tab.keyboard.press("Space");
      release();
      await tab.locator(`${LIVE} .nb-head`).waitFor();
      await settled(tab);
      expect(await focused(LIVE)).toBe(true);
      // the same task while the note cannot be written yet: it waits already, so this asks for the same thing
      if (before > 1) await tab.keyboard.press("Space");
      answer();
      await tab.locator(`${LIVE}[contenteditable="true"]`).waitFor();
      await marks(Math.min(before, 1));
      await settled(tab);
      expect(await focused(LIVE)).toBe(true);
      for (const presses of [1, 2, 3]) {
        await tab.keyboard.press("Space");
        await marks(Math.min(before, 1) + presses);
        expect(await focused(LIVE)).toBe(true);
      }
    } finally {
      release();
      answer();
      await close();
    }
  }
}, 120_000);

test("a key that goes down on a task in the first view and up later counts once, also right after another press", async () => {
  for (const after of ["the page's code", "the editor", "the text"]) {
    const { tab, release, close } = await open(1440, plan, { held: true });
    const answer = await holdText(tab);
    try {
      const other = task(tab, FIRST, "Order lanterns");
      await other.waitFor();
      await slow(tab);
      // the next key goes down in the same moment in which the last one ends
      await other.focus();
      await tab.keyboard.down("Space");
      await tab.evaluate(() =>
        document.addEventListener(
          "click",
          () => [...document.querySelectorAll<HTMLElement>("#notebook-note-preview input[type=checkbox]")][1]!.focus(),
          {
            once: true,
            capture: true,
          },
        ),
      );
      await tab.keyboard.up("Space");
      await tab.keyboard.down("Space");
      release();
      await tab.waitForFunction(() => window.notebookEarlyInput?.headAnswers);
      if (after !== "the page's code") await tab.waitForTimeout(700);
      if (after === "the text") answer();
      await tab.keyboard.up("Space");
      answer();
      await arrives(`- [x] ${HARBOUR}\n- [x] Order lanterns`);
      await settled(tab);
      expect(site.text()).toContain(`- [x] ${HARBOUR}\n- [x] Order lanterns`);
      expect(await tab.getByText("Please press again").count()).toBe(0);
    } finally {
      release();
      answer();
      await close();
    }
  }
}, 120_000);

/** Someone else puts a section above, gives a heading other words, and takes one away. */
const others = (content: Parameters<Parameters<typeof site.write>[0]>[0], step: number) => {
  const at = (words: string) => content.toString().indexOf(words);
  if (step === 0) content.insert(at("## Tasks"), "## News\n\nText.\n\n");
  else if (step === 1) content.insert(at("### Rule 6") + "### Rule 6".length, " for all");
  else content.delete(at("## Site"), "## Site\n\n".length);
};
const headingsShown = (tab: Page, list: string, count: number, words: string) =>
  tab.waitForFunction(
    ({ list, count, words }) => {
      const entries = [...document.querySelectorAll(`${list} li`)];
      return entries.length === count && entries.some((entry) => entry.textContent?.includes(words));
    },
    { list, count, words },
  );
for (const [width, list] of [
  [1440, ".nb-strokes ul"],
  [1440, ".cm-content .nb-contents"],
  [880, ".nb-panel-contents"],
] as const)
  test(`while others write, the focus, the list and a press that has begun stay: ${list}`, async () => {
    const { tab, close } = await open(width, plan);
    try {
      const told = () =>
        tab.evaluate(
          (type) => new Promise<void>((resolve) => window.addEventListener(type, () => resolve(), { once: true })),
          NOTE_HEAD_EVENT,
        );
      // the first edit of its own connects the editor to the others
      await tab.locator(".cm-line", { hasText: "Everyone who helps" }).click();
      await tab.keyboard.press("End");
      const first = told();
      await tab.keyboard.type("!");
      await arrives("on the list.!");
      await first;
      await stopWriting(tab);
      await settled(tab);
      if (list.startsWith(".nb-strokes")) {
        await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 900));
        await settled(tab);
        await tab.locator(".nb-strokes-lines").focus();
        await tab.locator(list).waitFor();
      } else if (width === 880) await tab.locator(".nb-bar-contents button").first().click();
      const entry = tab.locator(`${list} li button`, { hasText: "Rule 6" });
      await entry.focus();
      const element = await entry.elementHandle();
      for (const [step, count] of [11, 11, 10].entries()) {
        site.write((content) => others(content, step));
        await headingsShown(tab, list, count, step === 0 ? "News" : "Rule 6 for all");
        const focus = await element!.evaluate((entry) => ({
          drawn: entry.isConnected,
          on: document.activeElement === entry ? "the entry" : (document.activeElement?.outerHTML.slice(0, 120) ?? "nothing"),
        }));
        expect({ step, ...focus }).toEqual({ step, drawn: true, on: "the entry" });
      }
      expect(await element!.innerText()).toContain("Rule 6 for all");
      // the mouse is down on an entry while someone puts a heading above it: the entry stays under the mouse until it is up
      await settled(tab);
      const place = (await entry.boundingBox())!;
      await tab.mouse.move(place.x + 20, place.y + place.height / 2);
      await settled(tab);
      await tab.mouse.down();
      const written = told();
      site.write((content) => content.insert(content.toString().indexOf("### Rule 1"), "### Rule 0\n\nText.\n\n"));
      await written;
      await settled(tab);
      expect(await entry.boundingBox()).toEqual(place);
      await tab.mouse.up();
      await tab.waitForFunction(() => {
        const port = document.querySelector(".notebook-document-surface .k2b-scroll-area")!.getBoundingClientRect();
        const line = [...document.querySelectorAll(".cm-line")].find((row) => row.textContent?.includes("Rule 6"))?.getBoundingClientRect();
        return line !== undefined && line.top >= port.top && line.top < port.top + 80;
      });
      // what was written during the press is there now; the contents are drawn once the top is near, and hidden at 880 px
      await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 0));
      await tab.locator(`${LIVE} .nb-contents li`, { hasText: "Rule 0" }).waitFor({ state: "attached" });
    } finally {
      await close();
    }
  }, 60_000);

/** The row with the caret on the screen. */
const caretTop = (tab: Page) =>
  tab.evaluate(() => {
    const at = getSelection()!.anchorNode!;
    return (at instanceof Element ? at : at.parentElement!).closest(".cm-line")!.getBoundingClientRect().top;
  });
for (const mode of ["rich", "source"] as const)
  test(`an empty note begun without a title gets its line and contents above the text, and the row being written stays: ${mode}`, async () => {
    const { tab, close } = await open(1440, { ...plan, text: "", mode });
    try {
      await tab.locator(LIVE).click();
      await settled(tab);
      const start = await caretTop(tab);
      const order = () =>
        tab.evaluate(() =>
          [...document.querySelectorAll(".cm-content > *")]
            .slice(0, 2)
            .map((row) => (row.querySelector(".nb-head") ? "head" : row.textContent)),
        );
      expect(await tab.locator(`${LIVE} .nb-head`).count()).toBe(0);
      await tab.keyboard.type("Hello");
      expect(await order()).toEqual(["Hello", "head"]);
      await settled(tab);
      expect(Math.abs((await caretTop(tab)) - start)).toBeLessThanOrEqual(1);
      await tab.keyboard.press("Enter");
      await tab.keyboard.press("Enter");
      await settled(tab);
      const below = await caretTop(tab);
      expect(await order()).toEqual(["head", "Hello"]);
      await tab.keyboard.type("Text ");
      await settled(tab);
      expect(Math.abs((await caretTop(tab)) - below)).toBeLessThanOrEqual(1);
      await tab.keyboard.type("\n\n## One\n\n## Two\n\n## Three");
      await tab.locator(`${LIVE} .nb-contents`).waitFor();
      expect(await tab.locator(".nb-contents li .nb-nm").allInnerTexts()).toEqual(["One", "Two", "Three"]);
      expect(await order()).toEqual(["head", "Hello"]);
      await settled(tab);
      expect(await tab.locator(".nb-strokes").count()).toBe(0);
      // the same as when the note is opened again
      const drawn = () => tab.locator(LIVE).evaluate((note) => note.querySelector(".nb-head")!.getBoundingClientRect().top);
      const written = await drawn();
      await arrives("## Three");
      await tab.reload();
      await tab.locator(`${LIVE}[contenteditable="true"] .nb-contents`).waitFor();
      await settled(tab);
      expect(Math.abs((await drawn()) - written)).toBeLessThanOrEqual(1);
    } finally {
      await close();
    }
  }, 60_000);

test("the contents that a third heading brings leave the row being written where it is, once the page can scroll", async () => {
  const { tab, close } = await open(1440, {
    ...plan,
    text: `# Plan\n\n## One\n\n## Two\n\nWrite here.\n\n${Array(12).fill(paragraph).join("\n\n")}`,
  });
  try {
    await tab.locator(".cm-line", { hasText: "Write here." }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.press("Enter");
    await tab.keyboard.press("Enter");
    await settled(tab);
    const before = await caretTop(tab);
    await tab.keyboard.type("## Three");
    await tab.locator(`${LIVE} .nb-contents`).waitFor();
    await settled(tab);
    expect(Math.abs((await caretTop(tab)) - before)).toBeLessThanOrEqual(8);
  } finally {
    await close();
  }
}, 60_000);

test("a note that begins with a sentence has every heading in its contents", async () => {
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday"];
  const { tab, close } = await open(1440, { ...plan, text: `Welcome to all.\n\n${days.map((day) => `# ${day}\n\nText.`).join("\n\n")}` });
  try {
    expect(await tab.locator(".nb-contents li .nb-nm").allInnerTexts()).toEqual(days);
  } finally {
    await close();
  }
}, 60_000);
