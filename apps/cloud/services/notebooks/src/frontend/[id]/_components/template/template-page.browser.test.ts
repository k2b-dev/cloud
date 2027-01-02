/**
 * The page of a template as Cloud serves it, in a real browser: the strip that says so, its colours, the note it makes, and
 * the placeholders, which show as labels and are typed, chosen, changed and removed.
 * With NOTEBOOK_TEMPLATE_SHOTS=<dir>, the run also writes light screenshots for review.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, missedByFinger, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { paintedContrast } from "../../../../../../../../../packages/ui/test/painted-contrast";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { NOW, type NotePage, startNotePage } from "../head/note-page.browser-fixture";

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

const shots = process.env.NOTEBOOK_TEMPLATE_SHOTS;
const TEXT = [
  "# Meeting {{date}}",
  "",
  "Written down by {{author}} at {{time}}.",
  "",
  "| Step | Until |",
  "| --- | --- |",
  "| Invite | {{date-7}} |",
  "| Minutes | {{date+14}} |",
  "",
  ":::info",
  "Plan for {{week}}",
  ":::",
  "",
  "`{{date}}` and {{title}} stay.",
  "",
  "Last words.",
].join("\n");
const TARGET = { id: "trips1", title: "Meetings" };
const OTHERS: Record<string, NotePage> = { trips1: { text: "# Meetings" }, plans1: { text: "# Plans" } };

type Options = {
  text?: string;
  width?: number;
  locale?: "en" | "de";
  theme?: "light" | "dark";
  template?: boolean;
  annotations?: Annotation[];
};
const join = async (address: string, { width = 1440, theme = "light" }: Options = {}) => {
  const phone = width < 600;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone,
    hasTouch: phone,
    colorScheme: theme,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = pageErrors(page);
  await page.goto(address);
  await page.locator('.cm-content[contenteditable="true"]').waitFor();
  if (theme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
  await settled(page);
  return { page, errors, close: () => context.close() };
};
const open = (options: Options = {}) => {
  const { text = TEXT, locale = "en", template = true, annotations } = options;
  return join(site.serve({ text, locale, annotations, ...(template ? { template: { target: TARGET } } : {}) }, OTHERS), options);
};
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: resolve(shots, `${name}-${page.viewportSize()!.width}.png`) });
};
/** Waits until the server has the note's text like this. */
const arrives = async (expected: string, noteId = "note01") => {
  const until = performance.now() + 15_000;
  while (site.text(noteId) !== expected && performance.now() < until) await Bun.sleep(20);
  expect(site.text(noteId)).toBe(expected);
};
const labels = (page: Page) => page.locator(".cm-editor .nb-placeholder");
const line = (page: Page, words: string | RegExp) => page.locator(".cm-line", { hasText: words });
const list = (page: Page) => page.locator(".cm-tooltip-autocomplete li");
const panel = (page: Page) => page.locator(".nb-placeholders");
const strip = (page: Page) => page.locator(".nb-template");
const top = async (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => element.getBoundingClientRect().top);

for (const width of [1440, 390])
  test(`the strip says what the page is and keeps its place while the note scrolls, ${width} px`, async () => {
    const { page, errors, close } = await open({ width, text: `${TEXT}\n\n${"More words.\n\n".repeat(80)}` });
    try {
      expect(await strip(page).locator("b").textContent()).toBe("Template");
      expect(await strip(page).locator(".nb-template-place").innerText()).toContain("Meetings");
      const before = await strip(page).boundingBox();
      await shoot(page, "template");
      const port = page.locator(".notebook-document-surface .k2b-scroll-area");
      await port.evaluate((element) => element.scrollTo({ top: 600 }));
      await settled(page);
      expect(await strip(page).boundingBox()).toEqual(before);
      expect(await top(page, ".nb-template")).toBe(before!.y);
      await port.evaluate((element) => element.scrollTo({ top: 0 }));
      await settled(page);
      // Its lists lie over the page: nothing moves when one opens.
      const title = await top(page, ".cm-line");
      await strip(page).getByRole("button", { name: "Placeholders" }).click();
      await panel(page).waitFor();
      await shoot(page, "placeholders");
      expect([await strip(page).boundingBox(), await top(page, ".cm-line")]).toEqual([before, title]);
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "detached" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

/** A comment on words of the template, also on a placeholder. */
const comment = (number: number, quote: string, body: string): Annotation => ({
  id: `00000000-0000-4000-9000-${String(number).padStart(12, "0")}`,
  noteId: "note01",
  from: TEXT.indexOf(quote),
  to: TEXT.indexOf(quote) + quote.length,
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
  author: { kind: "user", id: "u1", name: "Jonas Kern", avatarHash: null },
  via: null,
  createdAt: NOW,
  editedAt: null,
  canEdit: false,
  canDelete: false,
  replies: [],
  repliesNextCursor: null,
  headingPath: [],
  acceptedOperationId: null,
});

for (const width of [1440, 390])
  test(`comments stand beside the text of a template, and never on the strip or a label, ${width} px`, async () => {
    const annotations = [comment(1, "by {{author}}", "Who takes the minutes?"), comment(2, "Last words", "Add the next date here.")];
    const { page, errors, close } = await open({ width, annotations, text: `${TEXT}\n\n${"More words.\n\n".repeat(80)}` });
    try {
      const faces = page.locator(".notebook-comments-face");
      const cards = page.locator('.notebook-comments > .notebook-comment[data-place="beside"]');
      const shown = width < 600 ? faces : cards;
      await shown.nth(1).waitFor();
      expect([await cards.count(), await faces.count()]).toEqual(width < 600 ? [0, 2] : [2, 0]);
      await shoot(page, "comments");
      const covered = () =>
        page.evaluate(() => {
          const boxes = (selector: string) => [...document.querySelectorAll(selector)].map((element) => element.getBoundingClientRect());
          const stands = boxes(".notebook-comments-face, .notebook-comments > .notebook-comment[data-place]");
          const labels = boxes(".cm-editor .nb-placeholder");
          return labels.filter((label) =>
            stands.some((one) => one.left < label.right && label.left < one.right && one.top < label.bottom && label.top < one.bottom),
          ).length;
        });
      expect(await covered()).toBe(0);
      // Scrolled away, they go below the strip, which keeps every one of its points.
      const before = await strip(page).boundingBox();
      await page.locator(".notebook-document-surface .k2b-scroll-area").evaluate((element) => element.scrollTo({ top: 130 }));
      await settled(page);
      expect(await strip(page).boundingBox()).toEqual(before);
      expect(
        await strip(page).evaluate((element) => {
          const { left, top, width, height } = element.getBoundingClientRect();
          return Array.from({ length: 40 }, (_, index) => left + ((index + 0.5) * width) / 40).filter(
            (x) => !element.contains(document.elementFromPoint(x, top + height - 4)),
          );
        }),
      ).toEqual([]);
      await page.locator(".notebook-document-surface .k2b-scroll-area").evaluate((element) => element.scrollTo({ top: 0 }));
      await settled(page);
      if (width < 600) {
        await faces.first().tap();
        const card = page.locator('.notebook-comments > .notebook-comment[data-place="open"]');
        await card.waitFor();
        expect(await card.textContent()).toContain("Who takes the minutes?");
        expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(before!.y + before!.height);
        await shoot(page, "comment-open");
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("nothing moves when the editor takes over from the first view", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  try {
    const address = site.serve({ text: TEXT, template: { target: TARGET } }, OTHERS);
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    await page.route("**/harness.js", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(address, { waitUntil: "commit" });
    await page.locator(".notebook-note-preview .nb-placeholder").first().waitFor();
    // `settled` would wait for `document.fonts.ready`, which WebKit gives only once the held script has run.
    await page.waitForFunction(
      () => document.fonts.status === "loaded" && [...document.fonts].some((font) => font.status === "loaded"),
      undefined,
      { polling: 50 },
    );
    const places = (root: string) =>
      page.locator(`${root} .nb-placeholder`).evaluateAll((all) =>
        all.map((label) => {
          const { x, y, width, height } = label.getBoundingClientRect();
          return [label.textContent, ...[x, y, width, height].map((value) => Math.round(value))];
        }),
      );
    const early = await places(".notebook-note-preview");
    // A label in a cell stands in the middle of its row, like the words beside it.
    const middle = (words: string) =>
      page.locator(".notebook-note-preview .md-table-cell", { hasText: words }).evaluate((cell) => {
        const { top, height } = (cell.querySelector(".nb-placeholder") ?? cell).getBoundingClientRect();
        return top + height / 2;
      });
    expect(Math.abs((await middle("Invite")) - (await middle("Date − 7 days")))).toBeLessThan(1);
    expect(early.map(([name]) => name)).toEqual(["Date", "Author", "Time", "Date − 7 days", "Date + 14 days", "Week"]);
    release();
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    await settled(page);
    expect(await places(".cm-editor")).toEqual(early);
  } finally {
    await context.close();
  }
}, 60_000);

for (const theme of ["light", "dark"] as const)
  test(`every text on the yellow paper has a contrast of 4.5:1, ${theme}`, async () => {
    const { page, close } = await open({ theme });
    try {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const on = (name: string, selector: string, ground = selector) => ({ name, selector, ground });
      const surface = ".notebook-document-surface";
      const contrast = await paintedContrast(page, [
        on("template", ".nb-template-text > b", ".nb-template"),
        on("where", ".nb-template-line", ".nb-template"),
        on("place", ".nb-template-place .nb-strip-btn"),
        on("placeholders", ".nb-template-deeds .nb-strip-btn:not([data-primary])"),
        on("use", ".nb-strip-btn[data-primary]"),
        on("more", ".nb-template-deeds > .k2-btn:last-child, .nb-template-deeds > :last-child .k2-btn", ".nb-template"),
        on("label in the title", '.cm-line .nb-placeholder[data-heading="1"]'),
        on("label in a line", ".cm-line .nb-placeholder:not([data-heading])"),
        on("label in a cell", ".k2b-ste-cell .nb-placeholder"),
        { name: "text", selector: ".cm-line:nth-of-type(3)", ground: surface },
        { name: "line under the title", selector: ".nb-title-meta", ground: surface },
      ]);
      for (const [name, value] of Object.entries(contrast)) expect([name, value >= 4.5]).toEqual([name, true]);
      const paper = await page.locator(surface).evaluate((element) => getComputedStyle(element).backgroundColor);
      expect(paper).toBe(theme === "light" ? "rgb(255, 252, 239)" : "rgb(27, 24, 17)");
    } finally {
      await close();
    }
  }, 60_000);

test("a note looks as before: no strip, no yellow paper, and a placeholder is plain text", async () => {
  const { page, close } = await open({ template: false });
  try {
    expect(await strip(page).count()).toBe(0);
    expect(await labels(page).count()).toBe(0);
    expect(await line(page, "Written down by").textContent()).toBe("Written down by {{author}} at {{time}}.");
    await line(page, "Last words.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" {{da");
    await arrives(TEXT.replace("Last words.", "Last words. {{da}}"));
    expect(await list(page).count()).toBe(0);
  } finally {
    await close();
  }
}, 60_000);

test("Use template makes one note, also when pressed twice, fills it in and selects its title", async () => {
  const { page, errors, close } = await open();
  try {
    const release = site.holdNext();
    const use = strip(page).getByRole("button", { name: "Use template" });
    await use.evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });
    release();
    await page.waitForURL("**/notes/new001**");
    await page.locator('.cm-content[contenteditable="true"]').waitFor();
    expect(site.sent.filter(({ call }) => call.startsWith("POST /api/notebooks/book01/notes"))).toEqual([
      { call: "POST /api/notebooks/book01/notes", body: { templateId: "note01" } },
    ]);
    expect(site.text("new001")).toContain("# Meeting Dec 26, 2026\n\nWritten down by Mira Solberg at 10:05.");
    expect(site.text("new001")).toContain("`{{date}}` and {{title}} stay.");
    await page.waitForFunction(() => document.getSelection()?.toString() === "Meeting Dec 26, 2026");
    expect(await strip(page).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the title of the new note is selected although the page swap moved the focus", async () => {
  // As `swapPage` leaves the new page before the editor is ready: on a visible heading, or on the whole page without one.
  for (const tag of ["h2", "div"]) {
    const { page, errors, close } = await open();
    try {
      await page.addInitScript((tag) => {
        document.addEventListener("readystatechange", () => {
          if (document.readyState !== "interactive" || !location.pathname.endsWith("/new001")) return;
          const focused = document.body.appendChild(document.createElement(tag));
          focused.id = "swapped";
          if (tag === "div") focused.dataset.navRoot = "";
          focused.tabIndex = -1;
          focused.focus();
          document.addEventListener("focusin", (event) => {
            if (event.relatedTarget === focused) focused.dataset.leftFor = (event.target as Element).className;
          });
        });
      }, tag);
      await strip(page).getByRole("button", { name: "Use template" }).click();
      await page.waitForURL("**/notes/new001**");
      await page.waitForFunction(() => document.getSelection()?.toString() === "Meeting Dec 26, 2026");
      expect(await page.locator("#swapped").getAttribute("data-left-for")).toContain("cm-content");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }
}, 60_000);

test("the place for new notes changes in the strip", async () => {
  const { page, close } = await open();
  try {
    const place = strip(page).locator(".nb-template-place .nb-strip-btn");
    await place.click();
    await page.getByRole("option", { name: "Plans" }).click();
    await page.waitForFunction(() => document.querySelector(".nb-template-place")?.textContent?.includes("Plans"));
    await place.click();
    await page.getByRole("option", { name: "Top level" }).click();
    await page.waitForFunction(() => document.querySelector(".nb-template-place")?.textContent?.includes("Top level"));
    expect(site.sent.filter(({ call }) => call.startsWith("PATCH")).map(({ body }) => body)).toEqual([
      { targetId: "plans1" },
      { targetId: null },
    ]);
  } finally {
    await close();
  }
}, 60_000);

test("placeholders show as labels with their names in the person's language; code and unknown names stay text", async () => {
  for (const [locale, names] of [
    ["en", ["Date", "Author", "Time", "Date − 7 days", "Date + 14 days", "Week"]],
    ["de", ["Datum", "Autor", "Uhrzeit", "Datum − 7 Tage", "Datum + 14 Tage", "Kalenderwoche"]],
  ] as const) {
    const { page, close } = await open({ locale });
    try {
      expect(await labels(page).allTextContents()).toEqual([...names]);
      expect(await line(page, "stay.").textContent()).toBe("`{{date}}` and {{title}} stay.");
      await arrives(TEXT);
    } finally {
      await close();
    }
  }
}, 60_000);

test("the caret steps over a label, Backspace takes it whole, and undo brings it back", async () => {
  const text = "# Plan\n\nBefore {{date+14}} after.";
  const { page, errors, close } = await open({ text });
  try {
    await line(page, "after.").click();
    await page.keyboard.press("Home");
    for (let step = 0; step < "Before ".length; step++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("!");
    await arrives("# Plan\n\nBefore {{date+14}}! after.");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("?");
    await arrives("# Plan\n\nBefore ?{{date+14}} after.");
    await page.keyboard.press("Backspace");
    await arrives(text);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(600); // a pause ends a step of the undo history
    await page.keyboard.press("Backspace");
    await arrives("# Plan\n\nBefore  after.");
    expect(await labels(page).count()).toBe(0);
    await page.keyboard.press("ControlOrMeta+z");
    await arrives(text);
    expect(await labels(page).allTextContents()).toEqual(["Date + 14 days"]);
    await page.keyboard.press("Delete");
    await arrives("# Plan\n\nBefore {{date+14}}after.");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("{{ opens the list at the caret: letters filter, Enter and Tab take, Escape closes", async () => {
  const text = "# Plan\n\nWrite";
  const { page, errors, close } = await open({ text });
  try {
    await line(page, "Write").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" {{");
    await list(page).first().waitFor();
    expect(await list(page).count()).toBe(7);
    const edges = await page.locator(".cm-completion-detail").evaluateAll((values) =>
      values.map((value) => {
        const text = document.createRange();
        text.selectNodeContents(value);
        return Math.round(text.getBoundingClientRect().right);
      }),
    );
    expect(new Set(edges).size).toBe(1);
    await shoot(page, "typing");
    await page.keyboard.type("mo");
    await page.waitForFunction(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length === 1);
    await page.keyboard.press("Enter");
    await arrives("# Plan\n\nWrite {{month}}");
    await page.keyboard.type(" {{date-3");
    await page.waitForFunction(() => document.querySelector(".cm-tooltip-autocomplete li")?.textContent?.includes("Date − 3 days"));
    await page.keyboard.press("Tab");
    await arrives("# Plan\n\nWrite {{month}} {{date-3}}");
    await page.keyboard.type(" {{");
    await list(page).first().waitFor();
    await page.keyboard.press("Escape");
    await list(page).first().waitFor({ state: "detached" });
    await page.keyboard.type("x");
    await arrives("# Plan\n\nWrite {{month}} {{date-3}} {{x}}");
    expect(await labels(page).allTextContents()).toEqual(["Month", "Date − 3 days"]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a placeholder typed to its end becomes a label, and the words after it stay behind it", async () => {
  const { page, close } = await open({ text: "# Plan\n\nWrite" });
  try {
    await line(page, "Write").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" {{date+14}} on");
    await arrives("# Plan\n\nWrite {{date+14}} on");
    expect(await labels(page).allTextContents()).toEqual(["Date + 14 days"]);
  } finally {
    await close();
  }
}, 60_000);

test("a press on a label changes it or takes it away, in the text, in a table and in a notice", async () => {
  const { page, errors, close } = await open();
  try {
    let expected = TEXT;
    const change = async (from: string, to: string, name: string) => {
      expected = expected.replace(from, to);
      await panel(page).waitFor({ state: "detached" });
      await arrives(expected);
      if (name) await labels(page).filter({ hasText: name }).first().waitFor();
    };
    await labels(page).filter({ hasText: "Author" }).click();
    await shoot(page, "change");
    await panel(page).getByRole("button", { name: /^Year/ }).click();
    await change("{{author}}", "{{year}}", "Year");

    const days = panel(page).getByRole("textbox");
    await labels(page).filter({ hasText: "Date + 14 days" }).click();
    expect(await days.inputValue()).toBe("14");
    await days.fill("many");
    await days.press("Enter");
    await panel(page).getByRole("alert").waitFor();
    expect(site.text()).toBe(expected);
    await days.fill("-3");
    await days.press("Enter");
    await change("{{date+14}}", "{{date-3}}", "Date − 3 days");

    await labels(page).filter({ hasText: "Week" }).click();
    await panel(page)
      .getByRole("button", { name: /^Month/ })
      .click();
    await change("{{week}}", "{{month}}", "Month");

    await labels(page).filter({ hasText: "Time" }).click();
    await panel(page).getByRole("button", { name: "Remove placeholder" }).click();
    await change("{{time}}", "", "");
    for (let step = 0; step < 4; step++) await page.keyboard.press("ControlOrMeta+z");
    await arrives(TEXT);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the strip's list inserts where the caret stands, in the title, a line and a cell", async () => {
  let text = "# Plan\n\nWrite here.\n\n| A | B |\n| --- | --- |\n| one | two |\n\nEnd";
  const { page, errors, close } = await open({ text });
  const insert = async (name: RegExp) => {
    await strip(page).getByRole("button", { name: "Placeholders" }).click();
    await panel(page).getByRole("button", { name }).click();
    await panel(page).waitFor({ state: "detached" });
  };
  try {
    // A template opens with the caret at the start of its title, before the mark of the heading.
    await insert(/^Year/);
    text = text.replace("# Plan", "# {{year}}Plan");
    await arrives(text);
    await line(page, "Write here.").click();
    await page.keyboard.press("End");
    await insert(/^Time/);
    await arrives(text.replace("here.", "here.{{time}}"));
    // The person writes on at once.
    await page.keyboard.type("!");
    await arrives(text.replace("here.", "here.{{time}}!"));
    const cell = page.locator(".k2b-ste-cell", { hasText: "two" });
    await cell.click();
    await page.keyboard.press("Enter");
    await page.keyboard.press("End");
    await insert(/^Month/);
    await arrives(text.replace("here.", "here.{{time}}!").replace("two", "two{{month}}"));
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a person without a mouse reaches a label, hears what it does, and gets their place back", async () => {
  const { page, close } = await open({ text: "# Plan\n\nBy {{author}}." });
  try {
    const label = page.getByRole("button", { name: "Author: change placeholder" });
    await label.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog", { name: "Change placeholder" }).waitFor();
    await page.keyboard.press("Escape");
    await panel(page).waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.matches(".nb-placeholder"));
  } finally {
    await close();
  }
}, 60_000);

test("a finger hits every label and every button of the strip", async () => {
  const { page, close } = await open({ width: 390 });
  try {
    expect(await missedByFinger(strip(page).getByRole("button"))).toEqual([]);
    await labels(page).filter({ hasText: "Author" }).tap();
    await panel(page).waitFor();
    await shoot(page, "change");
  } finally {
    await close();
  }
}, 60_000);

/** A small generator with a fixed seed, so every run does the same. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
test.each([1, 2])(
  "random writing around labels ends, once undone, as the template began, seed %d",
  async (seed) => {
    const next = random(seed);
    const pick = <T>(all: readonly T[]) => all[Math.floor(next() * all.length)]!;
    const { page, errors, close } = await open();
    try {
      await line(page, "Written down by").click();
      const done: string[] = [];
      for (let step = 0; step < 40; step++) {
        const key = pick([
          "ArrowLeft",
          "ArrowRight",
          "Backspace",
          "Delete",
          "Home",
          "End",
          "a",
          "b ",
          "{{",
          "}}",
          "{{week}}",
          "ArrowUp",
          "ArrowDown",
        ]);
        done.push(key);
        if (/^[A-Z]/.test(key)) await page.keyboard.press(key);
        else await page.keyboard.type(key);
        if (key === "{{") await page.keyboard.press("Escape");
      }
      for (let step = 0; step < 90; step++) await page.keyboard.press("ControlOrMeta+z");
      await arrives(TEXT);
      expect([done.join(" "), await labels(page).count(), errors]).toEqual([done.join(" "), 6, []]);
    } finally {
      await close();
    }
  },
  90_000,
);

test("two people write in one template: no word is lost, and the labels of both stay whole", async () => {
  const text = "# Plan\n\nOne {{date}} here.\n\nTwo {{author}} there.";
  const address = site.serve({ text, template: { target: null } }, OTHERS);
  const [one, two] = await Promise.all([join(address), join(address)]);
  try {
    await line(one.page, /^One/).click();
    await one.page.keyboard.press("End");
    await line(two.page, /^Two/).click();
    await two.page.keyboard.press("End");
    await Promise.all([
      one.page.keyboard.type(" first words {{year}} done", { delay: 15 }),
      two.page.keyboard.type(" second words {{month}} done", { delay: 15 }),
    ]);
    await arrives("# Plan\n\nOne {{date}} here. first words {{year}} done\n\nTwo {{author}} there. second words {{month}} done");
    for (const { page, errors } of [one, two]) {
      await page.waitForFunction(() => document.querySelectorAll(".cm-editor .nb-placeholder").length === 4);
      expect(errors).toEqual([]);
    }
  } finally {
    await Promise.all([one.close(), two.close()]);
  }
}, 60_000);
