/** Tags while a person writes: the list behind "#", Backspace, the caret, the menu, and two people at one tag. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { expect as playwrightExpect } from "playwright/test";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const TAGS = [
  { tag: "garden", count: 7 },
  { tag: "house/garden", count: 3 },
  { tag: "größe", count: 2 },
];
type Options = { locale?: "en" | "de"; tags?: Promise<unknown>; notes?: () => unknown; device?: BrowserContextOptions };
const open = async (doc: string, { locale = "en", tags, notes, device }: Options = {}) => {
  const context = await browser.newContext(device ?? { viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  await page.route("**/api/notebooks/*/tags*", async (route) => {
    await tags;
    await route.fulfill({ json: TAGS });
  });
  await page.route("**/tree/list*", (route) => {
    const answer = notes?.() ?? { total: 2, offset: 0, items: ["Beds", "Shed"].map((title) => listed(title)) };
    return route.fulfill(answer === "down" ? { status: 503 } : { json: answer });
  });
  const url = new URL(server.url.href);
  url.searchParams.set("doc", doc);
  url.searchParams.set("locale", locale);
  url.searchParams.set("tab", "");
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  return {
    page,
    async [Symbol.asyncDispose]() {
      await context.close();
      expect(errors).toEqual([]);
    },
  };
};
const listed = (title: string) => ({
  id: `Note-${title}`,
  title,
  parentId: null,
  position: 0,
  icon: null,
  lockedAt: null,
  hasChildren: false,
  updatedAt: "2026-10-01T00:00:00.000Z",
  tags: ["garden"],
});
const text = (page: Page) => page.evaluate(() => window.noteHarness.text());
const caretBehind = (page: Page, words: string) => page.evaluate((words) => window.noteHarness.placeCaret(words, words.length), words);
const caretAt = (page: Page) => page.evaluate(() => window.noteHarness.blocks().head);
const list = (page: Page) => page.locator(".cm-tooltip-autocomplete");
const choices = (page: Page) => list(page).locator("li .cm-completionLabel");

test('the list opens with "#" itself, also before the notebook has answered, and no letter is lost', async () => {
  const answer = Promise.withResolvers<void>();
  await using opened = await open("Start #own\n\nWrite ", { tags: answer.promise });
  const { page } = opened;
  await caretBehind(page, "Write ");
  // Letters come while the list is still asked for.
  await page.keyboard.type("#gar");
  answer.resolve();
  await playwrightExpect(choices(page)).toHaveText(["garden", "gar", "house/garden"]);
  expect(await text(page)).toBe("Start #own\n\nWrite #gar");
  await page.keyboard.press("Enter");
  expect(await text(page)).toBe("Start #own\n\nWrite #garden ");
  await list(page).waitFor({ state: "detached" });
});

test('"#" alone shows every tag, letters filter it, and Tab takes one while Escape keeps the text', async () => {
  await using opened = await open("Start #own\n\nWrite ");
  const { page } = opened;
  await caretBehind(page, "Write ");
  await page.keyboard.type("#");
  await playwrightExpect(choices(page)).toHaveText(["garden", "house/garden", "größe", "own"]);
  await page.keyboard.type("gr");
  await playwrightExpect(choices(page)).toHaveText(["größe", "gr"]);
  await page.keyboard.press("Tab");
  expect(await text(page)).toBe("Start #own\n\nWrite #größe ");
  await page.keyboard.type("and #gar");
  await playwrightExpect(choices(page).first()).toHaveText("garden");
  await page.keyboard.press("Escape");
  await list(page).waitFor({ state: "detached" });
  expect(await text(page)).toBe("Start #own\n\nWrite #größe and #gar");
  // A sign ends the tag.
  await page.keyboard.type(", then");
  expect(await list(page).count()).toBe(0);
  expect(await text(page)).toBe("Start #own\n\nWrite #größe and #gar, then");
});

test.each([
  ["a heading", "", "# Plan", "# Plan"],
  ["a number", "", "#1", "#1"],
  ["the middle of a word", "a", "#b", "a#b"],
  ["code", "`code`", "#b", "`code#b`"],
])("the list stays closed: %s", async (_name, line, typed, result) => {
  await using opened = await open(`Top\n\n${line}\n\nEnd`);
  const { page } = opened;
  await page.evaluate(([at]) => window.noteHarness.caret(at!), [5 + (line.endsWith("`") ? line.length - 1 : line.length)]);
  await page.keyboard.type(typed);
  await page.evaluate(() => window.noteHarness.settle());
  expect(await list(page).count()).toBe(0);
  expect(await text(page)).toBe(`Top\n\n${result}\n\nEnd`);
});

test("Backspace right behind a tag takes all of it, and one undo brings it back", async () => {
  await using opened = await open("Water #house/garden today\n\nEnd");
  const { page } = opened;
  await caretBehind(page, "#house/garden");
  await page.keyboard.press("Backspace");
  expect(await text(page)).toBe("Water  today\n\nEnd");
  await page.keyboard.type("it");
  await page.evaluate(() => window.noteHarness.undo());
  expect(await text(page)).toBe("Water  today\n\nEnd");
  await page.evaluate(() => window.noteHarness.undo());
  expect(await text(page)).toBe("Water #house/garden today\n\nEnd");
});

test("a letter that was just typed behind a name goes alone, so a mistake costs one key", async () => {
  await using opened = await open("Write \n\nEnd");
  const { page } = opened;
  await caretBehind(page, "Write ");
  await page.keyboard.type("#gardem");
  await page.keyboard.press("Backspace");
  expect(await text(page)).toBe("Write #garde\n\nEnd");
});

test("the caret never stands inside a drawn tag", async () => {
  const doc = "ab #garden cd";
  await using opened = await open(`Top\n\n${doc}\n\nEnd`);
  const { page } = opened;
  await caretBehind(page, "End");
  const from = 5 + doc.indexOf("#");
  const to = from + "#garden".length;
  await page.evaluate((at) => window.noteHarness.caret(at), 5 + doc.length);
  const places: number[] = [];
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press("ArrowLeft");
    places.push(await caretAt(page));
  }
  for (let step = 0; step < 8; step++) {
    await page.keyboard.press("ArrowRight");
    places.push(await caretAt(page));
  }
  expect(places.filter((at) => at > from && at < to)).toEqual([]);
  expect(places).toContain(from);
  expect(places).toContain(to);
});

for (const width of [1280, 390])
  for (const where of ["text", "table"] as const)
    test(`a tag opens its notes, and "Remove tag" takes it away: in the ${where}, ${width}px`, async () => {
      const doc = where === "text" ? "Water #garden today\n\nEnd" : "| A | B |\n| --- | --- |\n| Water #garden | x |\n\nEnd";
      const phone = { viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true };
      await using opened = await open(doc, width === 390 ? { device: phone } : {});
      const { page } = opened;
      const press = () => (width === 390 ? page.locator(".cm-tag").tap() : page.locator(".cm-tag").click());
      await press();
      await page.getByText("2 notes with this tag").waitFor();
      expect(await page.getByRole("menuitem").allInnerTexts()).toEqual(["Beds", "Shed", "Show in the list of notes", "Remove tag"]);
      expect(await page.getByRole("menuitem", { name: "Beds" }).getAttribute("href")).toBe("/app/notebooks/Book01/notes/Note-Beds");
      await page.getByRole("menuitem", { name: "Remove tag" }).click();
      await playwrightExpect(page.locator(".cm-tag")).toHaveCount(0);
      expect(await text(page)).toBe(doc.replace(where === "text" ? "#garden " : " #garden", ""));
      await page.evaluate(() => window.noteHarness.undo());
      expect(await text(page)).toBe(doc);
    });

test("the keyboard opens the menu and comes back to the tag", async () => {
  await using opened = await open("Water #garden today\n\nEnd", { locale: "de" });
  const { page } = opened;
  const tag = page.getByRole("button", { name: "#garden: Notizen mit diesem Tag" });
  await tag.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Tag entfernen" }).waitFor();
  await playwrightExpect(page.getByRole("menuitem", { name: "Beds" })).toBeFocused();
  await page.keyboard.press("Escape");
  await playwrightExpect(page.getByRole("menu")).toHaveCount(0);
  await playwrightExpect(tag).toBeFocused();
  expect(await text(page)).toBe("Water #garden today\n\nEnd");
});

test("a reader sees the notes and cannot remove the tag, also when writing ends while the menu is open", async () => {
  await using opened = await open("Water #garden today\n\nEnd");
  const { page } = opened;
  await page.locator(".cm-tag").click();
  await page.getByRole("menuitem", { name: "Remove tag" }).waitFor();
  await page.evaluate(() => window.noteHarness.setReadOnly(true));
  await playwrightExpect(page.getByRole("menuitem", { name: "Remove tag" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator(".cm-tag").click();
  await playwrightExpect(page.getByRole("menuitem")).toHaveText(["Beds", "Shed", "Show in the list of notes"]);
});

test("the menu says when the notes do not load, and asks again", async () => {
  let down = true;
  await using opened = await open("Water #garden today\n\nEnd", {
    notes: () => (down ? "down" : { total: 0, offset: 0, items: [] }),
  });
  const { page } = opened;
  // The browser itself reports the answer 503.
  await page.locator(".cm-tag").click();
  const retry = page.getByRole("menuitem", { name: "Loading the notes failed. Try again" });
  await retry.waitFor();
  down = false;
  await retry.click();
  await page.getByText("0 notes with this tag").waitFor();
});

test("the menu goes with its tag, and removes the right one of two after another person wrote", async () => {
  await using opened = await open("One #garden and two #garden\n\nEnd");
  const { page } = opened;
  await page.locator(".cm-tag").nth(1).click();
  const remove = page.getByRole("menuitem", { name: "Remove tag" });
  await remove.waitFor();
  await page.evaluate(() => window.noteHarness.edit(0, 0, "New: #other ", "peer"));
  await remove.click();
  expect(await text(page)).toBe("New: #other One #garden and two\n\nEnd");
  await page.locator(".cm-tag", { hasText: "#garden" }).click();
  await remove.waitFor();
  await page.evaluate(() => window.noteHarness.peerReplace("#garden", "garden"));
  await playwrightExpect(page.getByRole("menu")).toHaveCount(0);
});

test("two people at one tag end with the same text", async () => {
  await using opened = await open("Water #garden today\n\nEnd");
  const { page } = opened;
  await page.evaluate(() => window.noteHarness.delay(150));
  await caretBehind(page, "#garden");
  // One takes the tag away while the other makes its name longer.
  await page.keyboard.press("Backspace");
  await page.evaluate(() => window.noteHarness.peerType("#garden", "-bed"));
  await page.waitForFunction(() => {
    const { sent, text, peerText, editorText } = window.noteHarness;
    return sent() && text() === peerText() && editorText() === text();
  });
  expect(await text(page)).not.toContain("garden");
});

/** Numbers that are the same in every run. */
const numbers = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
test("after random writing around tags the editor shows the text of the note, and undo leads back to the beginning", async () => {
  const doc = "Water #garden and #größe today\n\n| A | B |\n| --- | --- |\n| #garden | x |\n\nEnd #house/garden";
  for (const seed of [1, 7, 42]) {
    await using opened = await open(doc);
    const { page } = opened;
    const next = numbers(seed);
    await caretBehind(page, "today");
    const keys = [
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Backspace",
      "Delete",
      " ",
      "a",
      "#",
      "g",
      "Enter",
      "Escape",
      "Home",
      "End",
    ];
    const pressed: string[] = [];
    for (let step = 0; step < 60; step++) {
      const key = keys[Math.floor(next() * keys.length)]!;
      pressed.push(key);
      await page.keyboard.press(key === " " ? "Space" : key);
      const same = await page.evaluate(() => window.noteHarness.editorText() === window.noteHarness.text());
      expect(same, `seed ${seed}: ${pressed.join(" ")}`).toBe(true);
    }
    for (let step = 0; step < 80 && (await text(page)) !== doc; step++) await page.evaluate(() => window.noteHarness.undo());
    expect(await text(page), `seed ${seed}: ${pressed.join(" ")}`).toBe(doc);
  }
}, 90_000);
