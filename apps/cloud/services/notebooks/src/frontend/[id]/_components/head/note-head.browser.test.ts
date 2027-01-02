import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { aroundCode, CODE_KINDS } from "../../../../lib/note-code.fixture";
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
  "The rules are in [rules.pdf](attach://File02).",
].join("\n");
const file = (id: string, filename: string, mimeType: string) => ({
  id,
  notebookId: "book01",
  filename,
  mimeType,
  sizeBytes: 98_304,
  kind: mimeType.startsWith("image/") ? ("image" as const) : ("file" as const),
  createdBy: null,
  createdAt: "2026-11-19T08:00:00.000Z",
});
const ada = { kind: "user" as const, id: "u-ada", displayName: "Ada Renz", avatarHash: null };
const link = (noteId: string, title: string, sentence: string | null) => ({
  noteId,
  title,
  sentence,
  icon: null,
  notebookId: "book01",
  notebookName: "Harbour",
  updatedAt: NOW,
});
const plan: NotePage = {
  text,
  head: {
    noteAuthors: { createdBy: ada, lastEditedBy: ada },
    updatedAt: "2026-11-20T10:30:00.000Z",
    initialActivity: {
      data: [{ id: "a1", actor: ada, action: "note.edited", metadata: {}, occurrenceCount: 1, lastOccurredAt: "2026-11-20T10:30:00.000Z" }],
      nextCursor: null,
    },
    attachments: [file("File02", "rules.pdf", "application/pdf"), file("File01", "site.svg", "image/svg+xml")],
    backlinks: [link("note07", "Meeting", "We agreed that the Plan opens at noon.")],
    backlinksTotal: 1,
    outgoing: [link("note08", "Contacts", null)],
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
const panel = (tab: Page) => tab.locator(".nb-panel[data-part]");
/** A phone's bar has the tools for writing while the caret stands in the text; nobody writes yet. */
const stopWriting = (tab: Page) => tab.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
const lineCount = async (tab: Page) => (await part(tab, "tasks").innerText()).trim();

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
      expect(await tab.locator(".nb-title-meta .nb-part").allInnerTexts()).toEqual([
        expect.stringContaining("Ada Renz · last changed"),
        "2 links",
        "2 files",
        "1 of 3 done",
      ]);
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
  test(`${width}: each part opens its panel at once, and Escape gives the focus back to it`, async () => {
    const { tab, errors, close } = await open(width, plan);
    try {
      for (const [name, says] of [
        ["change", ["7 versions", "All versions", "Ada Renz", "Created"]],
        ["links", ["Meeting", "We agreed that the Plan opens at noon.", "Contacts"]],
        ["files", ["rules.pdf", "site.svg", "96 KB"]],
        ["tasks", ["Book the stage", "Ask the harbour office", "Order lanterns"]],
      ] as const) {
        await part(tab, name).focus();
        await tab.keyboard.press("Enter");
        await panel(tab).waitFor();
        expect(await panel(tab).getAttribute("data-part")).toBe(name);
        for (const words of says) expect(await panel(tab).innerText()).toContain(words);
        expect(await part(tab, name).getAttribute("aria-expanded")).toBe("true");
        if (name === "change") {
          // the panel read the versions anew when it opened, and the focus is still in it
          while (!site.calls.some((call) => call.includes("/versions"))) await Bun.sleep(20);
          await settled(tab);
          expect(await tab.evaluate(() => !!document.activeElement?.closest('[data-k2-part="Popover"]'))).toBe(true);
        }
        const inside = await tab.evaluate(() => {
          const box = document.querySelector(".nb-panel")!.getBoundingClientRect();
          return box.left >= 0 && box.right <= innerWidth;
        });
        expect(inside).toBe(true);
        await tab.keyboard.press("Escape");
        await panel(tab).waitFor({ state: "hidden" });
        await tab.waitForFunction((name) => (document.activeElement as HTMLElement).dataset.nbPart === name, name);
        // the focus under the title is no writing: a phone's bar keeps its page half
        if (width === 390) await tab.locator(".nb-bar-contents button").first().waitFor();
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

const ROWS = [
  [1440, 8, 0],
  [1440, 12, 12],
  [390, 6, 0],
  [390, 8, 0],
  [390, 12, 0],
  [390, 0, 6],
  [390, 0, 8],
  [390, 0, 12],
  [390, 4, 4],
  [390, 12, 12],
] as const;
test.each(ROWS)(
  "%i: the panel of the links has as many rows as the line counts, %i to the note and %i from it",
  async (width, here, out) => {
    const some = (count: number, name: string) =>
      Array.from({ length: count }, (_, index) =>
        link(`${name}${index}`, `${name} ${index + 1}`, index % 2 ? null : "The Plan opens at noon."),
      );
    const { tab, errors, close } = await open(width, {
      ...plan,
      head: { ...plan.head, backlinks: some(here, "Meeting"), backlinksTotal: here, outgoing: some(out, "Contact") },
    });
    try {
      const counted = `${here + out} links`;
      expect(await part(tab, "links").innerText()).toBe(counted);
      await part(tab, "links").click();
      const rows = panel(tab).locator("a.nb-link");
      await rows.first().waitFor();
      await settled(tab);
      // of a list longer than the panel the rows come as they are scrolled to
      const seen = new Set(await rows.allInnerTexts());
      const box = tab.locator('[data-k2-part="Popover"]');
      const steps = await box.evaluate((element) => Math.ceil(element.scrollHeight / element.clientHeight));
      if (steps > 1)
        for (let step = 1; step <= steps * 2; step++) {
          await box.evaluate((element, step) => {
            element.scrollTop = (step * element.clientHeight) / 2;
          }, step);
          await settled(tab);
          for (const row of await rows.allInnerTexts()) seen.add(row);
        }
      expect([here, out, `${seen.size} links`]).toEqual([here, out, counted]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  },
  60_000,
);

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

test("a task checked before the text can be written reaches it", async () => {
  const { tab, errors, release, ready, close } = await open(1440, plan, { held: true });
  // the text the editor writes in comes later than its code
  let answer = () => {};
  const later = new Promise<void>((done) => {
    answer = done;
  });
  let asked = false;
  await tab.route(
    (url) => url.pathname.endsWith("/notes/note01/document"),
    async (route) => {
      asked = true;
      await later;
      await route.continue();
    },
  );
  try {
    await part(tab, "tasks").waitFor();
    await part(tab, "tasks").click();
    release();
    await panel(tab).getByRole("checkbox", { name: "Ask the harbour office" }).click();
    await tab.waitForFunction(() => document.querySelector('.nb-head [data-nb-part="tasks"]')?.textContent?.includes("2 of 3"));
    while (!asked) await Bun.sleep(20);
    expect(site.text()).toBe(text);
    // the page was read before somebody else added a task above
    site.write((content) => content.insert(content.toString().indexOf("- [ ] Ask the harbour office"), "- [ ] Print the map\n"));
    answer();
    await tab.waitForFunction(() => document.querySelector('.cm-content [data-nb-part="tasks"]')?.textContent?.includes("2 of 4"));
    await arrives("- [ ] Print the map\n- [x] Ask the harbour office");
    // and it is still there for the next look at the note
    await tab.reload();
    await ready();
    expect(await lineCount(tab)).toBe("2 of 4 done");
    expect(errors).toEqual([]);
  } finally {
    release();
    answer();
    await close();
  }
}, 60_000);

test("a task checked as soon as the panel opens reaches the text, whatever the editor is doing", async () => {
  // the box is pressed at another moment of the editor's start each time
  for (const wait of [0, 30, 80, 160, 300]) {
    const { tab, release, close } = await open(1440, plan, { held: true });
    try {
      await part(tab, "tasks").waitFor();
      await part(tab, "tasks").click();
      release();
      const box = panel(tab).getByRole("checkbox", { name: "Ask the harbour office" });
      await box.waitFor();
      await tab.waitForTimeout(wait);
      await box.click();
      await arrives("- [x] Ask the harbour office");
    } finally {
      release();
      await close();
    }
  }
}, 60_000);

test("a task checked in the panel changes the text for everybody while someone types in its line, and undo takes it back", async () => {
  const { tab, address, close } = await open(1440, plan);
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const second = await other.newPage();
    await second.goto(address);
    await second.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
    // the first edit of each page opens its connection
    await tab.locator(".cm-line", { hasText: "Everyone who helps" }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.type(" Here.");
    await arrives("list. Here.");
    await part(tab, "tasks").click();
    const box = panel(tab).getByRole("checkbox", { name: /Order lanterns/ });
    await second.locator(".cm-line", { hasText: "Order lanterns" }).click();
    await second.keyboard.press("End");
    const typing = second.keyboard.type(" for both stages", { delay: 25 });
    await box.click();
    expect(await lineCount(tab)).toBe("2 of 3 done");
    await typing;
    await arrives("- [x] Order lanterns for both stages");
    await second.waitForFunction(() => document.querySelector('.cm-content [data-nb-part="tasks"]')?.textContent?.includes("2 of 3"));
    // checked in the text, the panel follows
    await tab.waitForFunction(() => document.querySelector(".nb-panel-tasks")?.textContent?.includes("for both stages"));
    // one step takes back the press alone, never the other person's words
    await tab.keyboard.press("Escape");
    await tab.locator(".cm-content").focus();
    await tab.keyboard.press("ControlOrMeta+z");
    await arrives("- [ ] Order lanterns for both stages");
    expect(site.text()).toContain("list. Here.");
    // then this person's own words, however many steps their typing took
    const others = text.replace("Order lanterns", "Order lanterns for both stages");
    while (site.text() !== others) {
      await tab.keyboard.press("ControlOrMeta+z");
      await tab.waitForTimeout(50);
    }
  } finally {
    await other.close();
    await close();
  }
}, 60_000);

test("undo in both windows leads back to the text from the start, whoever typed and whoever checked", async () => {
  const { tab, address, close } = await open(1440, plan);
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const second = await other.newPage();
    await second.goto(address);
    await second.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
    await part(tab, "tasks").click();
    const box = panel(tab).getByRole("checkbox", { name: /Order lanterns/ });
    await second.locator(".cm-line", { hasText: "Order lanterns" }).click();
    await second.keyboard.press("End");
    const typing = second.keyboard.type(" and Saturday morning", { delay: 40 });
    for (let press = 0; press < 5; press++) {
      await box.click();
      await tab.waitForTimeout(120);
    }
    await typing;
    await arrives("- [x] Order lanterns and Saturday morning");
    await tab.keyboard.press("Escape");
    for (const page of [second, tab]) {
      await page.locator(".cm-content").focus();
      // every typed letter can be a step of its own
      const undone = page === second ? text.replace("[ ] Order", "[x] Order") : text;
      while (site.text() !== undone) {
        await page.keyboard.press("ControlOrMeta+z");
        await page.waitForTimeout(50);
      }
    }
    expect(site.text()).toBe(text);
  } finally {
    await other.close();
    await close();
  }
}, 60_000);

test("a file's button brings its place in the text into view", async () => {
  const { tab, close } = await open(1440, plan);
  try {
    await part(tab, "files").click();
    await panel(tab)
      .getByRole("button", { name: /Show rules\.pdf/ })
      .click();
    await tab.waitForFunction(() => {
      const place = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent?.includes("The rules are in"));
      const box = place?.getBoundingClientRect();
      return box !== undefined && box.top > 0 && box.bottom < innerHeight;
    });
    expect(await panel(tab).count()).toBe(0);
  } finally {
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
    await tab.waitForFunction(() => document.querySelector('.cm-content [data-nb-part="tasks"]')?.textContent?.trim() === "3 of 3 done");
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

test("each number says the same in the first view, in the editor and in its panel, and examples in code do not count", async () => {
  const { tab, release, ready, close } = await open(
    1440,
    {
      text: "# Plan\n\n- [x] One\n- [ ] Two\n\nSee [Contacts](note://note08), [closed](note://closed) and [rules.pdf](attach://File02).\n\n```md\n- [ ] Sample\n[Weather](note://note09) [site](attach://File01)\n```\n",
      head: { attachments: [file("File02", "rules.pdf", "application/pdf")], outgoing: [link("note08", "Contacts", null)] },
      files: [file("File02", "rules.pdf", "application/pdf"), file("File01", "site.svg", "image/svg+xml")],
      notes: [link("note08", "Contacts", null), link("note09", "Weather", null)],
    },
    { held: true },
  );
  try {
    const parts = tab.locator(".nb-title-meta .nb-part");
    const says = [expect.stringContaining("last changed"), "1 link", "1 file", "1 of 2 done"];
    await parts.first().waitFor();
    expect(await parts.allInnerTexts()).toEqual(says);
    release();
    await ready();
    await settled(tab);
    expect(await parts.allInnerTexts()).toEqual(says);
    // the first change makes the editor read the text again
    await tab.locator(".cm-line", { hasText: "One" }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.insertText(" [Weather](note://note09)");
    await tab.waitForFunction(() => document.querySelector('.cm-content [data-nb-part="links"]')?.textContent?.trim() === "2 links");
    expect(await parts.allInnerTexts()).toEqual([says[0], "2 links", "1 file", "1 of 2 done"]);
    for (const [name, entries, count] of [
      ["links", ".nb-link", 2],
      ["files", ".nb-file", 1],
      ["tasks", "input[type=checkbox], [role=checkbox]", 2],
    ] as const) {
      await part(tab, name).click();
      await panel(tab)
        .and(tab.locator(`[data-part="${name}"]`))
        .waitFor();
      expect(await panel(tab).locator(entries).count()).toBe(count);
      await tab.keyboard.press("Escape");
      await panel(tab).waitFor({ state: "hidden" });
    }
  } finally {
    release();
    await close();
  }
}, 60_000);

const kinds = Object.entries(CODE_KINDS);
const firstInline = kinds.findIndex(([kind]) => kind === "one backtick at the start");
for (const [which, apart, codes] of [
  ["blocks of code count as the editor draws them, in the panels too", true, kinds.slice(0, firstInline)],
  ["code inside a line counts as the editor draws it, in the panels too", true, kinds.slice(firstInline)],
  ["every kind of code counts as the editor draws it, also with links and tasks close by", false, kinds],
] as const)
  test(which, async () => {
    const ids = ["Above1", "Below1", "Inside"];
    const names = ["FileA1", "FileB1", "FileIn"];
    const { tab, close } = await open(1440, {
      text: "# Plan\n\nWords.",
      notes: ids.map((id) => link(id, id, null)),
      files: names.map((name) => file(name, `${name}.txt`, "text/plain")),
    });
    try {
      await tab.evaluate((event) => {
        window.addEventListener(event, (read) => {
          document.documentElement.dataset.read = (read as CustomEvent<{ outline: { text: string }[] }>).detail.outline[0]?.text;
        });
      }, NOTE_HEAD_EVENT);
      // the first edit of the page opens its connection
      await tab.locator(".cm-line", { hasText: "Words." }).click();
      await tab.keyboard.press("End");
      await tab.keyboard.type(" Here.");
      await arrives("Words. Here.");
      await stopWriting(tab);
      for (const [kind, code] of codes) {
        const title = `Code, ${kind}`;
        site.write((content) => {
          content.delete(0, content.length);
          content.insert(0, `# ${title}\n\n${aroundCode(code("Inside", "FileIn"), apart)}`);
        });
        await tab.waitForFunction((title) => document.documentElement.dataset.read === title, title);
        const drawn = await tab.locator(".cm-content").evaluate((content) => {
          const all = (selector: string, id: (element: HTMLElement) => string) => [
            ...new Set([...content.querySelectorAll<HTMLElement>(selector)].map(id)),
          ];
          const boxes = [...content.querySelectorAll<HTMLInputElement>("input.custom-list-task-marker")].map((box) => box.checked);
          return {
            links: all("[data-note-href]", (pill) => pill.dataset.noteHref!.split("/").at(-1)!),
            files: all("[data-attachment]", (pill) => pill.dataset.attachment!),
            boxes,
          };
        });
        const count = (many: number, word: string) => `${many} ${word}${many === 1 ? "" : "s"}`;
        const says = [
          count(drawn.links.length, "link"),
          count(drawn.files.length, "file"),
          `${drawn.boxes.filter(Boolean).length} of ${drawn.boxes.length} done`,
        ];
        const parts = tab.locator(".cm-content .nb-title-meta .nb-part:not([data-nb-part=change])");
        // links and files the text did not name before are looked up first
        await tab
          .waitForFunction(
            (says) =>
              says.every((words) =>
                [...document.querySelectorAll(".cm-content .nb-part")].some((part) => part.textContent?.trim() === words),
              ),
            says,
            { timeout: 5_000 },
          )
          .catch(() => {});
        expect([title, await parts.allInnerTexts()]).toEqual([title, says]);
        if (!apart) continue;
        const entries = async (name: string, selector: string) => {
          await part(tab, name).click();
          const shown = panel(tab).and(tab.locator(`[data-part="${name}"]`));
          await shown.waitFor();
          return shown.locator(selector).evaluateAll((all) => all.map((entry) => entry.textContent!.trim()));
        };
        expect([title, await entries("links", ".nb-link .nb-nm")]).toEqual([title, drawn.links]);
        expect([title, await entries("files", ".nb-file .nb-nm")]).toEqual([title, drawn.files.map((name) => `${name}.txt`)]);
        expect([title, (await entries("tasks", "[role=checkbox], input[type=checkbox]")).length]).toEqual([title, drawn.boxes.length]);
        await tab.keyboard.press("Escape");
        await panel(tab).waitFor({ state: "detached" });
      }
    } finally {
      await close();
    }
  }, 90_000);

for (const name of ["links", "files", "tasks"])
  test(`${name}: opening a code block and closing it again changes the counts together, and the panel stays at its button`, async () => {
    const { tab, address, close } = await open(1440, {
      text: "# Plan\n\n- [x] One\n- [ ] Two\n\n[Contacts](note://note08) [rules](attach://File02)\n\n```\nsample\n```\n\n- [ ] Three\n\n[Weather](note://note09) [site](attach://File01)",
      head: {
        attachments: [file("File02", "rules.pdf", "application/pdf"), file("File01", "site.svg", "image/svg+xml")],
        outgoing: [link("note08", "Contacts", null), link("note09", "Weather", null)],
      },
    });
    const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const second = await other.newPage();
      await second.goto(address);
      await second.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
      await tab.locator(".cm-line", { hasText: "Plan" }).first().click();
      await tab.keyboard.press("End");
      await tab.keyboard.type(" B");
      await arrives("# Plan B");
      await second.locator(".cm-line", { hasText: "sample" }).click();
      await second.keyboard.press("End");
      await second.keyboard.press("ArrowDown");
      await second.keyboard.press("End");
      await part(tab, name).click();
      await panel(tab).waitFor();
      await settled(tab);
      type Seen = { says: string; place: string };
      await tab.evaluate(() => {
        const seen: Seen[] = [];
        Object.assign(window, { seen });
        const look = () => {
          const says = [...document.querySelectorAll('.cm-content .nb-part:not([data-nb-part="change"])')]
            .map((part) => part.textContent!.trim())
            .join(", ");
          const box = document.querySelector<HTMLElement>(".nb-panel[data-part]");
          const line = document.querySelector(".cm-content .nb-title-meta")!.getBoundingClientRect();
          const below = document.querySelector(".cm-content .nb-head")!.getBoundingClientRect().bottom;
          const place = box ? [box.getBoundingClientRect().top, line.top, line.height, below].map(Math.round).join(" ") : "closed";
          const last = seen.at(-1);
          if (last?.says !== says || last.place !== place) seen.push({ says, place });
          requestAnimationFrame(look);
        };
        look();
      });
      const says = (words: string) =>
        tab.waitForFunction((words) => (window as unknown as { seen: Seen[] }).seen.at(-1)?.says === words, words);
      const [inside, outside] = ["1 link, 1 file, 1 of 2 done", "2 links, 2 files, 1 of 3 done"];
      await says(outside);
      for (let round = 0; round < 2; round++) {
        // the editor closes backticks in pairs, so one press can leave a closing line
        for (let press = 0; press < 3; press++) await second.keyboard.press("Backspace");
        await says(inside);
        await second.keyboard.type("```");
        await says(outside);
      }
      const seen = await tab.evaluate(() => (window as unknown as { seen: Seen[] }).seen);
      expect(new Set(seen.map(({ place }) => place)).size).toBe(1);
      expect(seen.map((step) => step.says)).toEqual([outside, inside, outside, inside, outside]);
      expect(site.calls.filter((call) => call.includes("/links?"))).toEqual([]);
    } finally {
      await other.close();
      await close();
    }
  }, 60_000);

test("three backticks in a line above the tasks take no part away", async () => {
  const contacts = link("note08", "Contacts", null);
  const rules = file("File02", "rules.pdf", "application/pdf");
  const { tab, close } = await open(1440, {
    text: "# Plan\n\nWords.\n\n- [x] One\n- [ ] Two\n\n[Contacts](note://note08) [rules](attach://File02)",
    head: { attachments: [rules], outgoing: [contacts] },
    notes: [contacts],
  });
  try {
    await tab.evaluate((event) => {
      window.addEventListener(event, (read) => {
        document.documentElement.dataset.words = String((read as CustomEvent<{ words: number }>).detail.words);
      });
    }, NOTE_HEAD_EVENT);
    await tab.locator(".cm-line", { hasText: "Words." }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.press("Enter");
    await tab.keyboard.type("```code``` is the word");
    await tab.waitForFunction(() => document.documentElement.dataset.words === "11");
    await settled(tab);
    expect((await tab.locator(".cm-content .nb-title-meta .nb-part").allInnerTexts()).slice(1)).toEqual([
      "1 link",
      "1 file",
      "1 of 2 done",
    ]);
  } finally {
    await close();
  }
}, 60_000);

test("only files that exist are counted, before and after the editor takes over", async () => {
  const rules = file("File02", "rules.pdf", "application/pdf");
  const named = "# Plan\n\n[map](attach://Gone01) and [rules.pdf](attach://File02)\n\n```md\n[sample](attach://Sample)\n```";
  for (const [words, attachments, says] of [
    [named, [rules], ["1 file"]],
    ["# Plan\n\nOnly [map](attach://Gone01) here.", [], []],
  ] as const) {
    const { tab, release, ready, close } = await open(
      1440,
      { text: words, head: { attachments: [...attachments] }, files: [rules, file("File03", "tents.pdf", "application/pdf")] },
      { held: true },
    );
    const files = tab.locator('.nb-title-meta [data-nb-part="files"]');
    try {
      await tab.locator("#notebook-note-preview .nb-head").waitFor();
      expect(await files.allInnerTexts()).toEqual([...says]);
      release();
      await ready();
      await settled(tab);
      expect(await files.allInnerTexts()).toEqual([...says]);
      // a list that cannot be loaded says so in the panel, also for the first file of a note
      await tab.route("**/notebooks/book01/attachments", (route) => route.fulfill({ status: 503, json: { message: "Not now" } }));
      await tab.locator(".cm-line", { hasText: "map" }).click();
      await tab.keyboard.press("ControlOrMeta+End");
      await tab.keyboard.insertText("\n\n[tents.pdf](attach://File03)");
      await files.click();
      await panel(tab).getByRole("button", { name: "Retry" }).waitFor();
      await tab.unroute("**/notebooks/book01/attachments");
      await panel(tab).getByRole("button", { name: "Retry" }).click();
      await panel(tab).locator(".nb-file .nb-nm", { hasText: "tents.pdf" }).waitFor();
      expect(await panel(tab).locator(".nb-file .nb-nm").allInnerTexts()).toEqual([...attachments.map((one) => one.filename), "tents.pdf"]);
      expect((await files.innerText()).trim()).toBe(says.length ? "2 files" : "1 file");
    } finally {
      release();
      await close();
    }
  }
}, 60_000);

/** What "Show in the note" marks; the mark fades within 1.5 seconds. */
const markedPlace = async (tab: Page) => {
  const marked = await tab.waitForFunction(
    () =>
      document
        .getAnimations()
        .filter((animation) => animation.timeline === document.timeline)
        .map((animation) => animation.effect)
        .filter((effect) => effect instanceof KeyframeEffect)
        .find((effect) =>
          effect.getKeyframes().some((frame) => String(frame.boxShadow).includes("0px 3px") || String(frame.boxShadow).includes("0 0 3px")),
        )?.target,
  );
  return marked.asElement()!;
};

for (const mode of ["rich", "source"] as const)
  test(`${mode}: "Show in the note" marks a file and a picture in the text`, async () => {
    // an example in a code block names the file first
    const { tab, close } = await open(1440, {
      ...plan,
      mode,
      text: text.replace("## Tasks", "```md\n[rules.pdf](attach://File02)\n```\n\n## Tasks"),
    });
    try {
      for (const [name, place] of [
        ["rules.pdf", '[data-attachment="File02"]'],
        ["site.svg", ".cm-image-widget img"],
      ] as const) {
        await part(tab, "files").click();
        await panel(tab)
          .getByRole("button", { name: new RegExp(`Show ${name}`) })
          .click();
        const element = await markedPlace(tab);
        if (mode === "rich") expect(await element.evaluate((target, selector) => target.matches(selector), place)).toBe(true);
        else
          expect(await element.textContent()).toBe(
            name === "rules.pdf" ? "The rules are in [rules.pdf](attach://File02)." : "![Plan](attach://File01)",
          );
        await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 0));
      }
    } finally {
      await close();
    }
  }, 60_000);

test('"Show in the note" marks the notice or the table where a picture in a link stays text', async () => {
  const link = "[![Plan](attach://File01)](note://note02)";
  for (const [block, around] of [
    [".cm-notice-card-widget", `:::info\n${link}\n:::`],
    [".k2b-ste-table", `| Site |\n| --- |\n| ${link} |`],
  ] as const) {
    const { tab, close } = await open(1440, { ...plan, text: `# Plan\n\n${"Words.\n\n".repeat(60)}${around}\n\nLast words.` });
    try {
      await part(tab, "files").click();
      await panel(tab)
        .getByRole("button", { name: /Show site\.svg/ })
        .click();
      const element = await markedPlace(tab);
      const inside = await element.evaluate((target, block) => target.matches(block) || target.querySelector(block) !== null, block);
      expect([block, await element.getAttribute("class"), inside]).toEqual([block, expect.any(String), true]);
      expect(await element.textContent()).toContain(link);
    } finally {
      await close();
    }
  }
}, 60_000);

test("a file and a heading inside a folded section open it", async () => {
  const { tab, close } = await open(1440, plan);
  try {
    const picture = tab.locator(".cm-image-widget img[src*='/attachments/File01/']");
    const fold = async () => {
      const heading = tab.locator(".cm-line.note-section-heading", { hasText: "Site" });
      await heading.hover();
      await heading.getByRole("button", { name: "Collapse section" }).click();
      await picture.waitFor({ state: "detached" });
    };
    await fold();
    await part(tab, "files").click();
    await panel(tab)
      .getByRole("button", { name: /Show site\.svg/ })
      .click();
    await picture.waitFor();
    await tab.waitForFunction(() => {
      const box = document.querySelector(".cm-image-widget img[src*='/attachments/File01/']")?.getBoundingClientRect();
      return box !== undefined && box.top > 0 && box.top < innerHeight;
    });
    await tab.locator(".notebook-document-surface .k2b-scroll-area").evaluate((port) => port.scrollTo(0, 0));
    await fold();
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

test("a link written into the text is counted and listed at once, and one that cannot be looked up offers to try again", async () => {
  const contacts = link("note08", "Contacts", null);
  const written = `${text}\n\nCall [Contacts](note://note08).`;
  const { tab, close } = await open(1440, {
    ...plan,
    text: written,
    head: { ...plan.head, outgoing: [contacts] },
    notes: [contacts, link("note09", "Weather", null), link("note10", "Harbour", null)],
  });
  try {
    const says = (words: string) =>
      tab.waitForFunction((now) => document.querySelector('.cm-content [data-nb-part="links"]')?.textContent?.trim() === now, words);
    await says("2 links");
    expect(site.calls.filter((call) => call.includes("/links?"))).toEqual([]);
    await tab.locator(".cm-line", { hasText: "Everyone who helps" }).click();
    await tab.keyboard.press("End");
    // a note this person cannot open is never told, and one of them asks the server once
    await tab.keyboard.insertText(" See [Weather](note://note09) and [closed](note://closed).");
    await says("3 links");
    expect(site.calls.filter((call) => call.includes("/links?"))).toHaveLength(1);
    await part(tab, "links").click();
    expect(await panel(tab).locator(".nb-link .nb-nm").allInnerTexts()).toEqual(["Meeting", "Contacts", "Weather"]);
    await tab.keyboard.press("Escape");
    await tab.route("**/notes/note01/links?*", (route) => route.fulfill({ status: 503, json: { message: "Not now" } }));
    await tab.locator(".cm-line", { hasText: "Everyone who helps" }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.insertText(" Or [Harbour](note://note10).");
    await part(tab, "links").click();
    const retry = panel(tab).getByRole("button", { name: "Retry" });
    await retry.waitFor();
    expect(await panel(tab).locator(".nb-link .nb-nm").allInnerTexts()).toEqual(["Meeting", "Contacts", "Weather"]);
    await tab.unroute("**/notes/note01/links?*");
    await retry.click();
    await says("4 links");
    await retry.waitFor({ state: "detached" });
    expect(await panel(tab).locator(".nb-link .nb-nm").allInnerTexts()).toEqual(["Meeting", "Contacts", "Weather", "Harbour"]);
  } finally {
    await close();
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
    await tab.keyboard.press("Escape");
    await part(tab, "tasks").click();
    const boxes = panel(tab).getByRole("checkbox");
    expect(await boxes.count()).toBe(3);
    for (const box of await boxes.all()) expect(await box.isDisabled()).toBe(true);
    expect(await tab.locator(".nb-contents li").count()).toBe(10);
    expect(site.calls.filter((call) => call.includes("/versions"))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a note without links, files, tasks and headings has only its last change", async () => {
  const { tab, close } = await open(1440, { text: "# Plan\n\nText.", head: { noteAuthors: { createdBy: ada, lastEditedBy: ada } } });
  try {
    expect(await tab.locator(".nb-title-meta .nb-part").count()).toBe(1);
    expect(await tab.locator(".nb-contents").count()).toBe(0);
    // a task typed now brings its part, without moving the caret
    await tab.locator(".cm-line", { hasText: "Text." }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.type("\n\n- [ ] Call the office");
    await part(tab, "tasks").waitFor();
    expect(await lineCount(tab)).toBe("0 of 1 done");
    await tab.keyboard.type(" today");
    while (!site.text().endsWith("- [ ] Call the office today")) await Bun.sleep(20);
  } finally {
    await close();
  }
}, 60_000);

for (const locale of ["en", "de"] as const)
  for (const width of [1440, 390])
    test(`${locale} at ${width}: a long name with its program gets shorter in the versions and the activity, and the time stays`, async () => {
      const word = locale === "de" ? "über" : "via";
      const maria = { ...ada, id: "u-maria", displayName: `Maria Schneider ${word} Weekly report export` };
      const anna = { ...ada, id: "u-anna", displayName: `Anna ${word} Backup` };
      const entry = (id: string, actor: typeof ada, action: string, occurrenceCount: number, lastOccurredAt: string) => ({
        id,
        actor,
        action,
        metadata: {},
        occurrenceCount,
        lastOccurredAt,
      });
      const { tab, close } = await open(width, {
        ...plan,
        locale,
        head: {
          ...plan.head,
          versions: {
            items: [
              { id: "v2", createdAt: "2026-11-20T10:30:00.000Z", contributors: [maria] },
              { id: "v1", createdAt: "2026-11-19T09:00:00.000Z", contributors: [anna, ada] },
            ],
            total: 7,
          },
          initialActivity: {
            data: [
              entry("a1", maria, "note.edited", 12, "2026-11-20T10:30:00.000Z"),
              entry("a2", maria, "note.restored", 1, "2026-11-18T08:00:00.000Z"),
              entry("a3", anna, "note.edited", 1, "2026-11-12T08:00:00.000Z"),
            ],
            nextCursor: null,
          },
        },
      });
      try {
        await part(tab, "change").click();
        await panel(tab).getByText(anna.displayName, { exact: true }).waitFor();
        await settled(tab);
        const shots = process.env.NOTEBOOKS_SERVICE_ACCOUNT_SHOTS;
        if (shots) await tab.screenshot({ path: `${shots}/head-${locale}-${width}.png`, animations: "disabled" });
        const rows = await panel(tab).evaluate((panel) => {
          const cut = (element: Element) => element.scrollWidth > element.clientWidth;
          const edge = panel.getBoundingClientRect().right;
          return [...panel.querySelectorAll(".nb-event")].map((row) => {
            const name = row.querySelector(".nb-nm > b") ?? row.querySelector(".nb-nm")!;
            const action = row.querySelector(".nb-nm > span");
            const time = row.querySelector("time")!;
            const box = time.getBoundingClientRect();
            return {
              name: name.textContent,
              shortened: cut(name),
              action: !!action && !cut(action),
              time: !!time.textContent && !cut(time) && box.right <= edge && box.left >= name.getBoundingClientRect().right,
              lines: Math.round(box.height / Number.parseFloat(getComputedStyle(time).lineHeight)),
            };
          });
        });
        const long = { name: maria.displayName, shortened: true, time: true, lines: 1 };
        expect(rows).toEqual([
          { ...long, action: false },
          { name: `${anna.displayName}, ${ada.displayName}`, shortened: expect.any(Boolean), action: false, time: true, lines: 1 },
          { ...long, action: true },
          // The longest action leaves room for the name.
          { ...long, action: expect.any(Boolean) },
          { name: anna.displayName, shortened: false, action: true, time: true, lines: 1 },
        ]);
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

test("more than a page of links loads at the end of the list, and a failure keeps those that stand there", async () => {
  const { tab, close } = await open(1440, { ...plan, head: { ...plan.head, backlinksTotal: 2 } });
  try {
    let asked = 0;
    await tab.route("**/api/notebooks/book01/notes/note01/backlinks?*", (route) =>
      ++asked === 1
        ? route.fulfill({ status: 503, json: { message: "Unavailable" } })
        : route.fulfill({
            json: { data: [link("note09", "Evening plan", "Read the Plan first.")], pagination: { total: 2, has_next: false } },
          }),
    );
    expect((await part(tab, "links").innerText()).trim()).toBe("3 links");
    await part(tab, "links").click();
    const retry = panel(tab).getByRole("button", { name: "Retry" });
    await retry.waitFor();
    expect(await panel(tab).innerText()).toContain("Meeting");
    await retry.click();
    await panel(tab).getByText("Read the Plan first.").waitFor();
    expect(await retry.count()).toBe(0);
  } finally {
    await close();
  }
}, 60_000);

test("the line, each panel, the contents and the lines at the edge pass the accessibility rules", async () => {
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
    // what a screen reader says for each part
    const about = tab.locator(".cm-content").getByRole("group", { name: "About this note" });
    for (const name of [/^Ada Renz · last changed/, "2 links", "2 files", "1 of 3 done"])
      expect(await about.getByRole("button", { name, exact: true }).count(), String(name)).toBe(1);
    for (const name of ["change", "links", "files", "tasks"]) {
      await part(tab, name).click();
      await panel(tab).waitFor();
      await settled(tab);
      expect(await violations(), name).toEqual([]);
      await tab.keyboard.press("Escape");
      await panel(tab).waitFor({ state: "hidden" });
    }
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
