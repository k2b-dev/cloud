import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled, waitInPage } from "../../../../../../../../../packages/ui/test/browser";
import { NOW, type NotePage, type SavedVersion, startNotePage } from "../head/note-page.browser-fixture";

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

const STATIONS = 14;
/** The note after the changes `rounds`: each says which station got which words. */
const story = (rounds: readonly (readonly [station: number, words: string])[]) => {
  const words = new Map(rounds);
  return [
    "# Harbour days",
    "",
    "Everyone who helps is on the list.",
    "",
    ...Array.from({ length: STATIONS }, (_, index) => index + 1).flatMap((station) => [
      `## Station ${station}`,
      "",
      `The crew of pier ${station} keeps the paths free and tells the office before leaving. ${words.get(station) ?? ""}`.trim(),
      "",
      `- Lanterns of pier ${station}`,
      `- Ropes of pier ${station}`,
      "",
    ]),
  ].join("\n");
};
const CHANGES: [at: string, by: string, station: number, words: string][] = [
  ["2026-11-18T08:00:00.000Z", "Ada Renz", 0, ""],
  ["2026-11-18T09:15:00.000Z", "Ada Renz", 2, "Bring gloves."],
  ["2026-11-19T10:00:00.000Z", "Jonas Falk", 12, "The crane is closed."],
  ["2026-11-19T16:30:00.000Z", "Ada Renz", 6, "Two boats arrive at noon."],
  ["2026-11-20T09:00:00.000Z", "Jonas Falk", 2, "Bring gloves and a torch."],
  ["2026-11-20T11:00:00.000Z", "Ada Renz", 6, "Three boats arrive at noon."],
];
const versions = (): SavedVersion[] =>
  CHANGES.map(([at, by], index) => ({
    id: `v${index + 1}`,
    at,
    by,
    text: story(CHANGES.slice(1, index + 1).map(([, , station, words]) => [station, words] as const)),
  })).toReversed();
const harbour = (change: Partial<NotePage> = {}): NotePage => {
  const all = versions();
  return { text: all[0]!.text, versions: all, ...change };
};

type Options = { history?: string; motion?: boolean; dark?: boolean };
const open = async (width: number, page: NotePage, { history, motion, dark }: Options = {}) => {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: motion ? "no-preference" : "reduce",
    colorScheme: dark ? "dark" : "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(20_000);
  const errors = pageErrors(tab);
  // what else the notebook did is not this page's subject
  await tab.route("**/overview/activity**", (route) => route.fulfill({ json: { data: [], nextCursor: null } }));
  const address = site.serve(page);
  await tab.goto(history === undefined ? address : `${address}?history=${encodeURIComponent(history)}`);
  const shown = page.as !== undefined || page.lockedAt !== undefined;
  await tab.locator(`.cm-content${shown ? "" : '[contenteditable="true"]'} .nb-head`).waitFor({ state: "attached" });
  // a transition in the note below a version never reports its end, because the browser leaves the note out
  if (!motion) await settled(tab);
  return { tab, errors, address, close: () => context.close() };
};
const openHistory = async (tab: Page) => {
  await tab.getByRole("button", { name: "More actions" }).click();
  await tab.getByRole("menuitem", { name: "Version history" }).click();
  await view(tab).locator("article h1").waitFor();
};
const view = (tab: Page) => tab.locator(".nb-history");
const article = (tab: Page) => tab.locator(".nb-history article");
const list = (tab: Page) => tab.locator(".nb-history-list");
const rows = (tab: Page) => list(tab).locator("button[data-key]");
const button = (tab: Page, name: string) => view(tab).getByRole("button", { name, exact: true });
/** Waits until the page shows these words of a version. */
const reads = (tab: Page, words: string) => article(tab).getByText(words, { exact: false }).first().waitFor({ state: "attached" });
const selected = (tab: Page) => list(tab).locator("button[aria-current]").getAttribute("data-key");
const askedFor = (tab: Page) => new URL(tab.url()).searchParams.get("history");
const addressSays = (tab: Page, at: string | null) => tab.waitForURL((url) => url.searchParams.get("history") === at);

/** The first line in view with words, and its place. */
const topLine = (tab: Page, scroller: string, lines: string) =>
  tab.evaluate(
    ({ scroller, lines }) => {
      const box = document.querySelector(scroller)!.getBoundingClientRect();
      const line = [...document.querySelectorAll(`${scroller} :is(${lines})`)].find(
        (one) => one.getBoundingClientRect().bottom > box.top + 30 && one.textContent!.trim(),
      )!;
      return { words: line.textContent!.replaceAll(/[^\p{L}\p{N} ]/gu, "").trim(), top: line.getBoundingClientRect().top - box.top };
    },
    { scroller, lines },
  );
const NOTE = ".notebook-document-surface .k2b-scroll-area";
const PAPER = ".nb-history .notebook-book-main";
const noteLine = (tab: Page) => topLine(tab, NOTE, ".cm-line");
const paperLine = (tab: Page) => topLine(tab, PAPER, "h1, h2, p, li");
/** Scrolls until the heading stands near the top of the view. */
const scrollTo = async (tab: Page, scroller: string, heading: string, top = 40) => {
  await tab.evaluate(
    async ({ scroller, heading, top }) => {
      const area = document.querySelector<HTMLElement>(scroller)!;
      const frame = () => new Promise((next) => requestAnimationFrame(next));
      const find = () => [...area.querySelectorAll(".cm-line, h2")].find((line) => line.textContent!.trim().endsWith(heading));
      // the editor draws only the lines around the view
      for (area.scrollTop = 0; !find(); area.scrollTop += 300) await frame();
      for (let off = 1, calm = 0; calm < 3; ) {
        off = find()!.getBoundingClientRect().top - area.getBoundingClientRect().top - top;
        area.scrollTop += off;
        calm = Math.abs(off) < 1 ? calm + 1 : 0;
        await frame();
      }
    },
    { scroller, heading, top },
  );
};
/** Someone else's change reaches this page the way the notebook's live events do. */
const announce = (tab: Page, type: "note.updated" | "note.deleted" = "note.updated") =>
  tab.evaluate((type) => {
    const event =
      type === "note.deleted" ? { type, notebookId: "book01", noteId: "note01" } : { type, notebookId: "book01", note: { id: "note01" } };
    window.dispatchEvent(new CustomEvent("notebooks.workspace.event", { detail: { cursor: null, event, cover: () => {} } }));
  }, type);

for (const width of [1440, 390])
  test(`${width}: the history opens over the note at the line being read, and closing leads back to it with every word and undo step`, async () => {
    const { tab, errors, close } = await open(width, harbour());
    try {
      await scrollTo(tab, NOTE, "Station 9");
      await tab.locator(".cm-line", { hasText: "crew of pier 9 " }).click();
      await tab.keyboard.press("End");
      await tab.keyboard.type(" Typed just before.");
      // settled: the history opens right after the last key, and the line is where it is then
      const line = await noteLine(tab);
      // a phone has the tools for writing in place of the bar
      if (width < 600) await tab.getByRole("button", { name: "Done", exact: true }).click();
      await openHistory(tab);

      // what was typed a moment ago is the newest state
      await reads(tab, "Typed just before.");
      await settled(tab);
      const paper = await paperLine(tab);
      expect(paper.words).toBe(line.words);
      expect(Math.abs(paper.top - line.top)).toBeLessThanOrEqual(2);
      expect(await rows(tab).first().innerText()).toContain("Current version");
      expect(await selected(tab)).toStartWith("now-");
      expect(await list(tab).locator(":focus").count()).toBe(1);

      // the list stands to the right of the note, and below it on a phone
      const [note, side] = [await view(tab).locator(".nb-history-note").boundingBox(), await view(tab).locator("aside").boundingBox()];
      if (width > 600) expect([side!.x, side!.y, side!.width]).toEqual([note!.x + note!.width, note!.y, 300]);
      else expect([side!.x, side!.y, side!.width]).toEqual([0, note!.y + note!.height, width]);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

      await tab.keyboard.press("Escape");
      await view(tab).waitFor({ state: "detached" });
      await addressSays(tab, null);
      await settled(tab);
      const back = await noteLine(tab);
      expect(back.words).toBe(line.words);
      expect(Math.abs(back.top - line.top)).toBeLessThanOrEqual(1);
      // the caret stands where it stood, and undo goes back through what was typed before
      // a phone keeps its keyboard away until the person taps the text
      if (width < 600) await tab.locator(".cm-line", { hasText: "crew of pier 9 " }).click();
      await tab.keyboard.type(" And after.");
      await tab.locator(".cm-line", { hasText: width < 600 ? "And after." : "Typed just before. And after." }).waitFor();
      const original = versions()[0]!.text;
      while (site.text() !== original) {
        await tab.keyboard.press("ControlOrMeta+z");
        await settled(tab);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 90_000);

test("the browser leaves out the note below a version, and the note keeps its line for a person who only reads while someone writes above it", async () => {
  const { tab, errors, close } = await open(1440, harbour());
  /** Whether the browser styles and draws the text of the note. */
  const drawn = () =>
    tab
      .locator(`${NOTE} .cm-line`)
      .first()
      .evaluate((line) => line.checkVisibility());
  try {
    await scrollTo(tab, NOTE, "Station 9");
    const line = await noteLine(tab);
    expect(await drawn()).toBe(true);
    await openHistory(tab);
    await settled(tab);
    expect(await drawn()).toBe(false);

    site.write((text) => text.insert(text.toString().indexOf("## Station 3"), "Somebody wrote this.\n\nAnd one more line.\n\n"));
    await announce(tab);
    await rows(tab).nth(6).waitFor();
    await tab.keyboard.press("Escape");
    await view(tab).waitFor({ state: "detached" });
    await settled(tab);
    expect(await drawn()).toBe(true);
    const back = await noteLine(tab);
    expect(back.words).toBe(line.words);
    expect(Math.abs(back.top - line.top)).toBeLessThanOrEqual(2);
    await scrollTo(tab, NOTE, "Station 3");
    await tab.locator(".cm-line", { hasText: "Somebody wrote this." }).waitFor();

    // paper shows the note and not its history
    await openHistory(tab);
    await tab.emulateMedia({ media: "print" });
    await settled(tab);
    await view(tab).waitFor({ state: "hidden" });
    expect(await tab.locator(".notebook-note-print").evaluate((copy) => copy.checkVisibility())).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the list has one group for each day, and each row names the time, the person and the headings", async () => {
  const { tab, errors, close } = await open(1440, harbour(), { history: "now" });
  try {
    expect(await list(tab).locator("h3").allInnerTexts()).toEqual([
      "Friday, November 20",
      "Thursday, November 19",
      "Wednesday, November 18",
    ]);
    expect((await rows(tab).allInnerTexts()).map((row) => row.split(/\s*\n\s*/))).toEqual([
      ["12:00", "Ada Renz", "Current version"],
      ["10:00", "Jonas Falk", "Station 2"],
      ["17:30", "Ada Renz", "Station 6"],
      ["11:00", "Jonas Falk", "Station 12"],
      ["10:15", "Ada Renz", "Station 2"],
      ["09:00", "Ada Renz", "Note created"],
    ]);
    expect(await button(tab, "Newer version").isDisabled()).toBe(true);
    // the editor below is out of reach for the keyboard and for a screen reader
    expect(await tab.evaluate(() => !!document.querySelector(".cm-content")!.closest("[inert]"))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a version has the tags of its own text, and the row with them leaves the text below where it was", async () => {
  const all = versions();
  const newest = { ...all[0]!, text: all[0]!.text.replace("on the list.", "on the list. #tide #crane") };
  const before = { ...all[1]!, text: all[1]!.text.replace("on the list.", "on the list. #tide") };
  const { tab, errors, close } = await open(1440, { text: newest.text, versions: [newest, before, ...all.slice(2)] });
  const top = (scope: string) =>
    tab
      .locator(`${scope} :is(p, .cm-line)`)
      .filter({ hasText: "Everyone who helps" })
      .evaluate((line) => Math.round(line.getBoundingClientRect().top));
  const tags = () => article(tab).locator(".nb-head .nb-tag").allInnerTexts();
  try {
    const inTheNote = await top(NOTE);
    await openHistory(tab);
    expect(await tags()).toEqual(["#tide", "#crane"]);
    expect(Math.abs((await top(".nb-history article")) - inTheNote)).toBeLessThanOrEqual(1);
    await rows(tab).nth(1).click();
    await waitInPage(
      tab,
      "the version before stands",
      () => document.querySelectorAll(".nb-history article .nb-head .nb-tag").length === 1,
    );
    expect(await tags()).toEqual(["#tide"]);
    expect(await article(tab).locator(".nb-head .nb-tag").getAttribute("href")).toBe("/app/notebooks/book01/notes?tag=tide&mode=write");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a click, the arrow keys, Home, End and two buttons turn the page, and the first visible line stays", async () => {
  const { tab, errors, close } = await open(1440, harbour(), { history: "now" });
  try {
    await scrollTo(tab, PAPER, "Station 5");
    const place = async () => (await article(tab).getByRole("heading", { name: "Station 5", exact: true }).boundingBox())!.y;
    const before = await place();
    await rows(tab).nth(0).focus();
    // version 5 differs at station 6, in view
    await tab.keyboard.press("ArrowDown");
    await reads(tab, "Two boats arrive at noon.");
    expect(await selected(tab)).toBe("v5");
    expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
    // version 4 differs at station 2 alone, far above: the page goes there
    await tab.keyboard.press("ArrowDown");
    await article(tab).getByText("Bring gloves and a torch.").waitFor({ state: "detached" });
    expect(
      await article(tab)
        .getByText("crew of pier 2 ")
        .evaluate((line) => line.getBoundingClientRect().top > 0),
    ).toBe(true);
    expect(await place()).toBeGreaterThan(before);
    await tab.keyboard.press("End");
    await reads(tab, "Harbour days");
    expect(await selected(tab)).toBe("v1");
    expect(await button(tab, "Older version").isDisabled()).toBe(true);
    await tab.keyboard.press("Home");
    await reads(tab, "Three boats arrive at noon.");
    await tab.keyboard.press("ArrowUp");
    expect(await selected(tab)).toBe("v6");
    expect(await tab.evaluate(() => document.activeElement?.getAttribute("data-key"))).toBe("v6");
    await rows(tab).nth(2).click();
    await reads(tab, "Two boats arrive at noon.");
    expect(await selected(tab)).toBe("v4");
    await button(tab, "Newer version").click();
    expect(await selected(tab)).toBe("v5");
    await button(tab, "Older version").click();
    expect(await selected(tab)).toBe("v4");
    await addressSays(tab, CHANGES[3]![0]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

for (const motion of [true, false])
  test(`what changed ${motion ? "fades in, and nothing else does" : "stands at once with reduced motion"}`, async () => {
    const { tab, close } = await open(1440, harbour(), { history: "now", motion });
    try {
      await scrollTo(tab, PAPER, "Station 5");
      await rows(tab).nth(0).focus();
      // the version is loaded by now: wait until its neighbor is, too
      await waitInPage(tab, "the neighbors load", () =>
        performance.getEntriesByType("resource").some(({ name }) => name.includes("/drawn?")),
      );
      const faded = await tab.evaluate(() => {
        const seen: string[] = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
          if (this.closest(".nb-history article")) seen.push(this.textContent!);
          return animate.apply(this, args);
        };
        Object.assign(window, { faded: seen });
        return seen;
      });
      expect(faded).toEqual([]);
      await tab.keyboard.press("ArrowDown");
      await reads(tab, "Two boats arrive at noon.");
      const after: string[] = await tab.evaluate(() => Reflect.get(window, "faded"));
      if (motion) expect(after).toEqual([expect.stringContaining("Two boats arrive at noon.")]);
      else expect(after).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("a held key on a slow line ends at the last press, and no late answer draws over it", async () => {
  const { tab, errors, close } = await open(1440, harbour(), { history: "now" });
  try {
    await waitInPage(tab, "the neighbors load", () =>
      performance.getEntriesByType("resource").some(({ name }) => name.includes("/drawn?")),
    );
    await tab.reload();
    await article(tab).locator("h1").waitFor();
    const waiting: (() => void)[] = [];
    site.calls.length = 0;
    site.answers.wait = (url) => (url.pathname.endsWith("/drawn") ? new Promise<void>((go) => waiting.push(go)) : undefined);
    await rows(tab).nth(0).focus();
    // the page may have asked for neighbors before this line was slow; what matters is where it ends
    for (let press = 0; press < 5; press++) await tab.keyboard.down("ArrowDown");
    await tab.keyboard.up("ArrowDown");
    expect(await selected(tab)).toBe("v1");
    expect(await tab.evaluate(() => document.activeElement?.getAttribute("data-key"))).toBe("v1");
    if (waiting.length > 0) {
      // the version before stays until the new one is there, and its row says that it loads
      await rows(tab).nth(5).getByText("Loading the version …").waitFor();
      expect(await article(tab).locator("h1").count()).toBe(1);
    }
    const released = setInterval(() => waiting.splice(0).forEach((go) => void go()), 50);
    try {
      await article(tab).getByText("boats arrive").waitFor({ state: "detached" });
      await article(tab).getByText("The crane is closed.").waitFor({ state: "detached" });
    } finally {
      clearInterval(released);
    }
    site.answers.wait = null;
    await settled(tab);
    expect(await selected(tab)).toBe("v1");
    expect(await article(tab).innerText()).not.toContain("Bring gloves");
    expect(site.calls.filter((call) => call.includes("/drawn")).length).toBeLessThanOrEqual(4);
    await addressSays(tab, CHANGES[0]![0]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("an error stays visible, leaves the version before it, and a second try loads", async () => {
  const long = Array.from({ length: 30 }, (_, index) => version(index)).toReversed();
  const { tab, close } = await open(1440, { text: long[0]!.text, versions: long }, { history: "now" });
  try {
    site.answers.failing = 503;
    await rows(tab).nth(15).click();
    const failed = view(tab).getByText("Loading the version failed. The one before it still shows.");
    await failed.waitFor();
    expect(await article(tab).innerText()).toContain("Round 29");
    expect(await button(tab, "Restore").isDisabled()).toBe(true);
    site.answers.failing = null;
    await view(tab).getByRole("status").getByRole("button", { name: "Retry" }).click();
    await reads(tab, "Round 14");
    expect(await failed.count()).toBe(0);
  } finally {
    await close();
  }
}, 60_000);

/** One of many versions, an hour apart. */
const version = (index: number): SavedVersion => ({
  id: `r${index}`,
  at: new Date(Date.parse("2026-11-01T00:00:00.000Z") + index * 3_600_000).toISOString(),
  by: "Ada Renz",
  text: `# Log\n\n## Costs\n\nRound ${index}`,
});

test("a long history loads more rows as a person scrolls or turns, and a failed part can be tried again", async () => {
  const long = Array.from({ length: 70 }, (_, index) => version(index)).toReversed();
  const { tab, close } = await open(1440, { text: long[0]!.text, versions: long }, { history: "now" });
  try {
    expect(await rows(tab).count()).toBeLessThan(70);
    site.answers.failing = 500;
    await rows(tab).last().scrollIntoViewIfNeeded();
    await list(tab).getByText("Loading more versions failed.").waitFor();
    site.answers.failing = null;
    await list(tab).getByRole("button", { name: "Retry" }).click();
    await list(tab).locator('[data-key="r35"]').waitFor();
    await rows(tab).first().click();
    while ((await selected(tab)) !== "r0") await tab.keyboard.press("End");
    await reads(tab, "Round 0");
    expect(await rows(tab).count()).toBe(70);
    expect(await rows(tab).last().innerText()).toContain("Note created");
  } finally {
    await close();
  }
}, 60_000);

test("reload, Back, Forward and a shared link lead to the same version", async () => {
  const { tab, errors, address, close } = await open(1440, harbour());
  try {
    await openHistory(tab);
    await rows(tab).nth(2).click();
    await reads(tab, "Two boats arrive at noon.");
    await addressSays(tab, CHANGES[3]![0]);
    await tab.reload();
    await reads(tab, "Two boats arrive at noon.");
    expect(await selected(tab)).toBe("v4");
    await settled(tab);
    await tab.goBack();
    await view(tab).waitFor({ state: "detached" });
    expect(askedFor(tab)).toBeNull();
    await tab.goForward();
    await reads(tab, "Two boats arrive at noon.");
    expect(await selected(tab)).toBe("v4");
    await tab.goBack();
    await view(tab).waitFor({ state: "detached" });

    await tab.goto(`${address}?history=${encodeURIComponent(CHANGES[2]![0])}`);
    await reads(tab, "The crane is closed.");
    expect(await selected(tab)).toBe("v3");
    await settled(tab);
    // a page that arrived with its history closes it without leaving the note
    await button(tab, "Close history").click();
    await view(tab).waitFor({ state: "detached" });
    await addressSays(tab, null);
    await tab.locator('.cm-content[contenteditable="true"]').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the page says that a version is gone and shows the nearest one", async () => {
  const { tab, close } = await open(1440, harbour(), { history: "2026-11-19T10:20:00.000Z" });
  try {
    await view(tab).getByText("This version does not exist any more.").waitFor();
    expect(await selected(tab)).toBe("v3");
    expect(askedFor(tab)).toBe("2026-11-19T10:20:00.000Z");
    await rows(tab).nth(1).click();
    expect(await view(tab).getByText("This version does not exist any more.").count()).toBe(0);
  } finally {
    await close();
  }
  // one that goes while its history is open
  const long = Array.from({ length: 30 }, (_, index) => version(index)).toReversed();
  const second = await open(1440, { text: long[0]!.text, versions: long }, { history: "now" });
  try {
    site.dropVersion("r14");
    await rows(second.tab).nth(15).click();
    await view(second.tab).getByText("This version does not exist any more.").waitFor();
    await reads(second.tab, "Round 15");
    await list(second.tab).locator('[data-key="r14"]').waitFor({ state: "detached" });
    expect(await selected(second.tab)).toBe("r15");
  } finally {
    await second.close();
  }
}, 60_000);

test("someone else's new version joins the list, and the person stays where they are", async () => {
  const { tab, errors, close } = await open(1440, harbour(), { history: CHANGES[3]![0] });
  try {
    await scrollTo(tab, PAPER, "Station 7");
    const line = await paperLine(tab);
    site.write((text) => text.insert(text.length, "\nOne more word.\n"));
    await announce(tab);
    await rows(tab).nth(6).waitFor();
    expect(await selected(tab)).toBe("v4");
    expect(await paperLine(tab)).toEqual(line);

    // who looks at the unsaved words stays with them when they are saved, and when somebody writes on; the address has a
    // time once the words are a version
    await rows(tab).nth(0).click();
    await reads(tab, "One more word.");
    await addressSays(tab, "now");
    const entries = await tab.evaluate(() => history.length);
    site.saveVersion("v7", "Jonas Falk", "2026-11-20T12:05:00.000Z");
    await announce(tab);
    await list(tab).locator('[data-key="v7"][aria-current]').waitFor();
    expect(await rows(tab).count()).toBe(7);
    await addressSays(tab, "2026-11-20T12:05:00.000Z");
    expect(await tab.evaluate(() => history.length)).toBe(entries);
    site.write((text) => text.insert(text.length, "\nAnd another.\n"));
    await announce(tab);
    await rows(tab).nth(7).waitFor();
    expect(await selected(tab)).toBe("v7");
    expect(await article(tab).innerText()).not.toContain("And another.");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("words that are typed over before they are drawn lead to the newest ones, without a notice", async () => {
  const { tab, errors, close } = await open(1440, harbour(), { history: CHANGES[3]![0] });
  try {
    site.write((text) => text.insert(text.length, "\nFirst words.\n"));
    site.answers.wait = async (url) => {
      // the list names the first words, and somebody types on before they are asked for
      if (!url.pathname.endsWith("/drawn") || !url.searchParams.get("keys")!.includes("now-")) return;
      site.answers.wait = null;
      site.write((text) => text.insert(text.length, "\nSecond words.\n"));
    };
    await announce(tab);
    await rows(tab).nth(6).waitFor();
    await rows(tab).nth(0).click();
    await reads(tab, "Second words.");
    expect(await selected(tab)).toStartWith("now-");
    expect(await view(tab).getByRole("status").innerText()).toBe("");
    expect(await rows(tab).count()).toBe(7);
    await addressSays(tab, "now");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** Everything with words in the view of the note or of a version, and where it stands. */
const places = (tab: Page, scroller: string, parts: string) =>
  tab.evaluate(
    ({ scroller, parts }) => {
      const box = document.querySelector(scroller)!.getBoundingClientRect();
      return [...document.querySelectorAll(`${scroller} :is(${parts})`)].flatMap((part) => {
        const words = part.textContent!.replaceAll(/[^\p{L}\p{N} ]/gu, "").trim();
        const { top } = part.getBoundingClientRect();
        return words && part.checkVisibility() ? [{ words, top: top - box.top }] : [];
      });
    },
    { scroller, parts },
  );
for (const width of [1440, 1024])
  for (const [contents, stations] of [
    ["a short", 4],
    ["a long", 16],
  ] as const)
    for (const tags of ["", " #tide"])
      test(`${width}: every block of a note with ${contents} list of contents${tags && " and a tag"} stands where it stood when the history opens`, async () => {
        const text = [
          "# Harbour days",
          "",
          `Everyone helps.${tags}`,
          "",
          ...Array.from({ length: stations }, (_, index) => `## Station ${index + 1}\n\nA line for pier ${index + 1}.\n`),
        ].join("\n");
        const { tab, errors, close } = await open(width, {
          text,
          versions: [{ id: "v1", at: CHANGES[5]![0], by: "Ada Renz", text }],
        });
        const head = ".nb-tag:not(.nb-tag-add), .nb-prop-name, .nb-contents-head, .nb-contents li, .nb-contents-more";
        try {
          const note = await places(tab, NOTE, `${head}, .cm-line`);
          await openHistory(tab);
          await settled(tab);
          const paper = await places(tab, PAPER, `${head}, h1, h2, p`);
          // the editor draws only what is near the view
          const both = Math.min(note.length, paper.length);
          expect(both).toBeGreaterThan(stations);
          const shared = paper.slice(0, both);
          expect(shared.map(({ words }) => words)).toEqual(note.slice(0, both).map(({ words }) => words));
          const moved = shared.flatMap(({ words, top }, index) => {
            const by = Math.round(top - note[index]!.top);
            return Math.abs(by) > 1 ? [`${words}: ${by} px`] : [];
          });
          expect(moved).toEqual([]);
          if (tags) {
            // the list takes room from the note, but the tag still stands in one line, left of the contents
            const tag = (await article(tab).locator(".nb-head .nb-tag").boundingBox())!;
            expect(tag.height).toBeLessThan(24);
            expect(tag.x + tag.width).toBeLessThan((await article(tab).locator(".nb-contents").boundingBox())!.x);
          }
          // what stands in the article as a paragraph is one of the text
          expect(await article(tab).locator(".nb-head p").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      }, 60_000);

test("only the cells of a long table that differ are touched, and the row being read stays", async () => {
  const table = (round: number) =>
    [
      "# Stock",
      "",
      "| Part | Place | Count |",
      "| --- | --- | --- |",
      ...Array.from({ length: 120 }, (_, row) => `| Part ${row + 1} | Shelf ${(row % 9) + 1} | ${row === 99 ? `${round} pieces` : row} |`),
      ...(round > 1 ? ["| Late part | Shelf 1 | 1 |"] : []),
    ].join("\n");
  const all = [2, 1].map((round) => ({ id: `t${round}`, at: `2026-11-20T0${round}:00:00.000Z`, by: "Ada Renz", text: table(round) }));
  const { tab, close } = await open(1440, { text: table(2), versions: all }, { history: "now" });
  try {
    await article(tab).getByRole("cell", { name: "Part 98", exact: true }).scrollIntoViewIfNeeded();
    await settled(tab);
    const before = (await article(tab).getByRole("cell", { name: "Part 98", exact: true }).boundingBox())!.y;
    await tab.evaluate(() => {
      const touched = new Set<string>();
      Object.assign(window, { touched });
      new MutationObserver((changes) => {
        for (const { target, addedNodes, removedNodes } of changes) {
          const part = target instanceof Element ? target : target.parentElement!;
          if (part.closest(".nb-head")) continue;
          for (const node of removedNodes) if (node instanceof Element) touched.add(`gone: ${node.tagName} ${node.textContent}`);
          for (const node of addedNodes) if (node instanceof Element) touched.add(`new: ${node.tagName} ${node.textContent}`);
          touched.add(`${part.closest("td, tbody")?.tagName}${part.closest("td") ? ` ${part.closest("td")!.textContent}` : ""}`);
        }
      }).observe(document.querySelector(".nb-history article")!, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    });
    await rows(tab).nth(1).click();
    await reads(tab, "1 pieces");
    expect(await tab.evaluate(() => [...(Reflect.get(window, "touched") as Set<string>)].toSorted())).toEqual([
      "TBODY",
      "TD 1 pieces",
      "gone: TR Late partShelf 11",
    ]);
    expect(await article(tab).locator("tbody tr").count()).toBe(120);
    expect(
      Math.abs((await article(tab).getByRole("cell", { name: "Part 98", exact: true }).boundingBox())!.y - before),
    ).toBeLessThanOrEqual(1);
  } finally {
    await close();
  }
}, 60_000);

test("a version reads the same whatever version the person came from", async () => {
  const texts = [
    "# Plan\n\nFirst line.\n\n- [ ] Book\n- [x] Ask\n- Order\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |",
    "# Plan B\n\nNew line.\n\nFirst **bold** line.\n\n- [x] Book\n- [ ] Ask now\n- Order\n  - inside\n\n| A | B |\n| --- | --: |\n| 1 | *2* |\n| 3 | 4 |",
    "# Plan B\n\n## Part\n\nFirst [linked](https://example.com) line.\n\n> Said.\n\n1. Book\n2. Ask\n\n| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |",
    "# Plan\n\n## Part two\n\n> Said by **two**.\n\n![Plan](attach://File01)\n\nLast line.\n\n- Order",
    "# Plan\n\nFirst line.\n\nLast line.\n\n- [x] Ask\n- Order\n\n| A | B |\n| --- | --- |\n| 3 | 4 |",
  ];
  const all = texts
    .map((text, index) => ({
      id: `s${index + 1}`,
      at: `2026-11-20T0${index + 1}:00:00.000Z`,
      by: index % 2 ? "Jonas Falk" : "Ada Renz",
      text,
    }))
    .toReversed();
  const { tab, errors, close } = await open(1440, { text: all[0]!.text, versions: all }, { history: "now" });
  try {
    /** The page as it stands, and as the server drew the version; figures are drawn here. */
    const both = (key: string) =>
      tab.evaluate(async (key) => {
        const [version] = await (await fetch(`/api/notebooks/book01/notes/note01/history/drawn?keys=${key}&mode=write`)).json();
        const plain = (html: string) => {
          const copy = document.createElement("template");
          copy.innerHTML = html.replace(/>\s+</g, "><").trim();
          for (const figure of copy.content.querySelectorAll("figure, img")) figure.replaceWith(figure.tagName);
          return copy.innerHTML;
        };
        return [plain(document.querySelector(".nb-history article")!.innerHTML), plain(version.html)];
      }, key);
    await rows(tab).nth(2).click();
    await waitInPage(tab, "every version loads", () => {
      const loaded = performance
        .getEntriesByType("resource")
        .filter(({ name, responseEnd }) => name.includes("/drawn?") && responseEnd > 0);
      return ["s1", "s2", "s3", "s4"].every((key) => loaded.some(({ name }) => name.includes(key)));
    });
    await settled(tab);
    // the newest version says "last changed" here, so the way leads over it and compares the others
    for (const index of [1, 2, 3, 4, 2, 4, 1, 3, 1, 4, 0, 4, 3, 0, 2, 1]) {
      await rows(tab).nth(index).click();
      if (index === 0) continue;
      const [shown, drawn] = await both(all[index]!.id);
      expect(shown).toBe(drawn!);
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("pictures and diagrams that get their height later do not move the line being read", async () => {
  const added = ["![Plan](attach://File01)", "", "```mermaid", "flowchart TD", "A[Arrive] --> B[Unload]", "B --> C[Leave]", "```", ""].join(
    "\n",
  );
  const text = (drawn: boolean) =>
    story(drawn ? [[5, "The plan is above."]] : []).replace("## Station 2\n", `${drawn ? `${added}\n` : ""}## Station 2\n`);
  const all = [true, false].map((drawn, index) => ({
    id: drawn ? "with" : "without",
    at: `2026-11-20T0${9 - index}:00:00.000Z`,
    by: "Ada Renz",
    text: text(drawn),
  }));
  const { tab, errors, close } = await open(1440, { text: text(true), versions: all }, { history: all[1]!.at });
  try {
    await scrollTo(tab, PAPER, "Station 4", 60);
    const heading = article(tab).getByRole("heading", { name: "Station 4", exact: true });
    const before = (await heading.boundingBox())!.y;
    await rows(tab).nth(0).click();
    await article(tab).locator("img.notebook-book-diagram").waitFor({ state: "attached" });
    await waitInPage(tab, "the picture has its height", () =>
      [...document.querySelectorAll<HTMLImageElement>(".nb-history article img")].every((image) => image.height > 40),
    );
    await settled(tab);
    expect(Math.abs((await heading.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
    await rows(tab).nth(1).click();
    await article(tab).locator('img[alt="Plan"]').waitFor({ state: "detached" });
    expect(Math.abs((await heading.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("Restore brings a version back for everyone, and Undo the words from before", async () => {
  const { tab, errors, close } = await open(1440, harbour());
  try {
    await tab.locator(".cm-line", { hasText: "Everyone who helps" }).click();
    await tab.keyboard.press("End");
    await tab.keyboard.type(" Never saved.");
    await openHistory(tab);
    await reads(tab, "Never saved.");
    for (const name of ["Restore", "As new note"]) expect(await button(tab, name).isDisabled()).toBe(true);
    await rows(tab).nth(4).click();
    await article(tab).getByText("The crane is closed.").waitFor();
    await button(tab, "Restore").click();
    await view(tab).waitFor({ state: "detached" });
    await tab.locator(".cm-line", { hasText: "Never saved." }).waitFor({ state: "detached" });
    expect(site.text()).toBe(versions()[3]!.text);
    await tab.getByRole("button", { name: "Undo", exact: true }).click();
    await tab.locator(".cm-line", { hasText: "Never saved." }).waitFor();
    expect(site.text()).toContain("Three boats arrive at noon.");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("Restore brings a version back in a note that nobody typed in since it opened", async () => {
  const { tab, errors, close } = await open(1440, harbour(), { history: CHANGES[2]![0] });
  try {
    await button(tab, "Restore").click();
    await view(tab).waitFor({ state: "detached" });
    await announce(tab);
    await tab.locator(".cm-line", { hasText: "Bring gloves." }).waitFor();
    expect(site.text()).toBe(versions()[3]!.text);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a failed restore says so and leaves the note as it is", async () => {
  const { tab, close } = await open(1440, harbour(), { history: CHANGES[1]![0] });
  try {
    await tab.route("**/restore", (route) => route.fulfill({ status: 500, json: { message: "" } }));
    await button(tab, "Restore").click();
    await tab.getByText("The note still reads as before. Try it again.").waitFor();
    expect(await view(tab).count()).toBe(1);
    expect(site.text()).toBe(versions()[0]!.text);
    await button(tab, "As new note").click();
    await tab.waitForURL(/\/notes\/copy01$/);
    expect(site.text("copy01")).toBe(versions()[4]!.text);
    await tab.locator('.cm-content[contenteditable="true"] .nb-head').waitFor();
  } finally {
    await close();
  }
}, 60_000);

test("a reader turns the pages without Restore, and a locked note says why it is not restored", async () => {
  const reader = await open(1440, harbour({ as: "reader" }));
  try {
    await openHistory(reader.tab);
    await rows(reader.tab).nth(1).click();
    await reads(reader.tab, "Two boats arrive at noon.");
    expect(await rows(reader.tab).count()).toBe(6);
    expect(await view(reader.tab).locator("footer").count()).toBe(0);
    expect(reader.errors).toEqual([]);
  } finally {
    await reader.close();
  }
  const locked = await open(1440, harbour({ lockedAt: NOW }), { history: CHANGES[1]![0] });
  try {
    expect(await button(locked.tab, "Restore").isDisabled()).toBe(true);
    expect(await button(locked.tab, "As new note").isDisabled()).toBe(false);
  } finally {
    await locked.close();
  }
}, 60_000);

test("a right that is taken away and a note that is deleted meanwhile", async () => {
  const { tab, close } = await open(1440, harbour(), { history: "now" });
  try {
    await view(tab).locator("footer").waitFor();
    site.become({ as: "reader" });
    await announce(tab);
    await view(tab).locator("footer").waitFor({ state: "detached" });
    expect(await selected(tab)).toBe("v6");
    site.answers.failing = 403;
    await announce(tab);
    await view(tab).getByText("Loading the history is not possible because the note is deleted or you may no longer read it.").waitFor();
    await announce(tab, "note.deleted");
    await view(tab).waitFor({ state: "detached" });
  } finally {
    await close();
  }
}, 60_000);

test("a click on one of the last versions under the title opens exactly that one", async () => {
  const items = versions()
    .slice(0, 3)
    .map(({ id, at, by }) => ({
      id,
      createdAt: at,
      contributors: [{ kind: "user" as const, id: `u-${by}`, displayName: by, avatarHash: null }],
    }));
  const { tab, close } = await open(1440, harbour({ head: { versions: { items, total: 6 } } }));
  try {
    await tab.locator('.nb-head [data-nb-part="change"]').click();
    const panel = tab.locator(".nb-panel[data-part]");
    expect(await panel.locator("a.nb-event").count()).toBe(3);
    await panel.locator("a.nb-event").nth(2).click();
    await reads(tab, "Two boats arrive at noon.");
    expect(await selected(tab)).toBe("v4");
    expect(await panel.count()).toBe(0);
    await addressSays(tab, CHANGES[3]![0]);
  } finally {
    await close();
  }
}, 60_000);

test("a history that does not load says so, and the note stays as it was", async () => {
  const { tab, close } = await open(1440, harbour({ locale: "de" }));
  try {
    site.answers.failing = 500;
    await tab.getByRole("button", { name: "Weitere Aktionen" }).click();
    await tab.getByRole("menuitem", { name: "Versionsverlauf" }).click();
    await view(tab).getByText("Laden des Verlaufs fehlgeschlagen.").waitFor();
    await tab.locator(".cm-line", { hasText: "Everyone who helps" }).waitFor();
    site.answers.failing = null;
    await view(tab).getByRole("button", { name: "Erneut versuchen" }).click();
    await article(tab).locator("h1").waitFor();
    expect(await list(tab).locator("h3").first().innerText()).toBe("Freitag, 20. November");
    expect(await rows(tab).nth(1).innerText()).toContain("Station 2");
  } finally {
    await close();
  }
}, 60_000);
