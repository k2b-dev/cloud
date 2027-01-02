/** The line above a table, which a host with formulas has: its address, its input, and what it never moves. */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/text-editor-browser-harness";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let collected: string[] = [];
/** Holds back the part of the editor that comes later, as a slow connection does. */
let release: (() => void) | undefined;
let held: Promise<void> | undefined;
afterEach(() => {
  const errors = collected;
  collected = [];
  expect(errors).toEqual([]);
});
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [new URL("../../test/text-editor-browser-harness.ts", import.meta.url).pathname],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    splitting: true,
  });
  if (!build.success) throw new AggregateError(build.logs, "Editor harness build failed");
  const files = new Map(
    await Promise.all(build.outputs.map(async (output) => [output.path.replace(/^\.?/, ""), await output.text()] as const)),
  );
  const entry = build.outputs.find((output) => output.kind === "entry-point")!.path.replace(/^\.?/, "");
  const later = [...files].filter(([path, code]) => path !== entry && code.includes('k2b-ste-line-input"')).map(([path]) => path);
  const css = await Bun.file(new URL("../styles/text-editor.css", import.meta.url)).text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const code = files.get(pathname);
      if (code !== undefined) {
        if (later.includes(pathname)) await held;
        return new Response(code, { headers: { "content-type": "application/javascript" } });
      }
      return new Response(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px;font-family:Arial;--k2b-text:#18181b;--k2b-text-secondary:#3f3f46;--k2b-text-muted:#71717a;--k2b-surface:#fff;--k2b-surface-muted:#f4f4f5;--k2b-border:#ddd;--k2b-font-sans:Arial;--k2b-action:#2563eb;--k2b-selected:rgb(37 99 235 / 12%);--k2b-hover:rgb(0 0 0 / 5%);--k2b-focus-ring:#2563eb;--k2b-focus-width:2px} ${css}</style></head><body class="k2b-ui"><div id="root" class="k2b-ste-host"></div><button id="after-editor">After editor</button><script type="module" src="${entry}"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  release?.();
  await browser?.close();
  server?.stop(true);
});

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true };
const open = async (doc: string, options = desktop) => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  collected = pageErrors(page);
  await page.goto(server.url.href);
  await page.waitForSelector(".k2b-ste-cell");
  await page.evaluate((doc) => window.sharedEditorHarness.loadWithLine(doc), doc);
  return page;
};
const table = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.map((cell) => cell || " ").join(" | ")} |`).join("\n");
const small = `Before\n\n${table([
  ["A", "B", "C"],
  ["one", "two", "three"],
  ["four", "=A1+1", "six"],
])}\n\nAfter`;
const cell = (page: Page, r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
const input = (page: Page) => page.locator(".k2b-ste-line-input");
const text = (page: Page) => page.evaluate(() => window.sharedEditorHarness.text());
const errors = (page: Page) => page.evaluate(() => window.sharedEditorHarness.errors());
/** The line's address and content, what the field of the table holds, and which of the two a person writes in. */
const line = (page: Page) =>
  page.evaluate(() => {
    const line = document.querySelector<HTMLElement>(".k2b-ste-line")!;
    if (!line.hasAttribute("data-active")) return "idle";
    const field = document.querySelector<HTMLElement>(".k2b-ste-field")!;
    const input = line.querySelector(".k2b-ste-line-input")!;
    const where = document.activeElement === input ? "line" : document.activeElement === field ? "cell" : "elsewhere";
    return `${line.querySelector(".k2b-ste-line-address")!.textContent} ${input.textContent} | ${field.dataset.state} ${field.textContent} | ${where}`;
  });

test("the line names the chosen cells and shows what is stored there", async () => {
  const page = await open(small);
  expect(await line(page)).toBe("idle");
  expect(await page.locator(".k2b-ste-line-name").innerText()).toBe("Table");
  await cell(page, 1, 0).click();
  expect(await line(page)).toBe("A2 one | chosen  | cell");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  expect(await line(page)).toBe("B3 =A1+1 | chosen  | cell");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowUp");
  expect(await line(page)).toBe("B2:C3 =A1+1 | chosen  | cell");
  // Every key in the cell stands in the line as well.
  await cell(page, 0, 2).click();
  let typed = "";
  for (const letter of "=B2*2") {
    await page.keyboard.type(letter);
    typed += letter;
    expect(await line(page)).toBe(`C1 ${typed} | over ${typed} | cell`);
  }
  await page.keyboard.press("Escape");
  expect(await line(page)).toBe("C1 C | chosen  | cell");
  await page.locator("#after-editor").click();
  expect(await line(page)).toBe("idle");
});

test("a click into the line opens the cell there, and typing at once after any click loses nothing", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await input(page).click({ position: { x: 200, y: 15 } });
  await page.keyboard.type("!");
  expect(await line(page)).toBe("B2 two! | open two! | line");
  expect(await text(page)).toBe(small.replace("two", "two!"));
  // Back into the open cell, with the caret where the click was.
  await page.locator(".k2b-ste-field").click({ position: { x: 11, y: 14 } });
  await page.keyboard.type("-");
  expect(await line(page)).toBe("B2 -two! | open -two! | cell");
  await input(page).click({ position: { x: 200, y: 15 } });
  await page.keyboard.type("?");
  expect(await text(page)).toBe(small.replace("two", "-two!?"));
  // All of it was one visit to the cell, so one undo takes it back.
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);
  expect(await errors(page)).toEqual([]);
});

test("Enter, Tab and Escape do in the line what they do in the cell", async () => {
  const page = await open(small);
  const into = async (r: number, c: number) => {
    await cell(page, r, c).click();
    await input(page).click({ position: { x: 300, y: 15 } });
  };
  await into(1, 0);
  await page.keyboard.type("1");
  await page.keyboard.press("Enter");
  expect(await line(page)).toBe("A3 four | chosen  | cell");
  await into(1, 0);
  await page.keyboard.type("2");
  await page.keyboard.press("Tab");
  expect(await line(page)).toBe("B2 two | chosen  | cell");
  await into(1, 1);
  await page.keyboard.press("Shift+Tab");
  expect(await line(page)).toBe("A2 one12 | chosen  | cell");
  await into(1, 2);
  await page.keyboard.type("gone");
  await page.keyboard.press("Escape");
  expect(await line(page)).toBe("C2 three | chosen  | cell");
  expect(await text(page)).toBe(small.replace("one", "one12"));
  // The arrows move in the text and never leave the line.
  await into(1, 1);
  for (const key of ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"]) await page.keyboard.press(key);
  expect(await line(page)).toBe("B2 two | open two | line");
});

test("the button puts an equals sign in the cell, and never in a title", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await page.locator(".k2b-ste-line-formula").click();
  await page.keyboard.type("A2");
  expect(await line(page)).toBe("B2 =A2 | open =A2 | line");
  await page.keyboard.press("Escape");
  expect(await text(page)).toBe(small);
  // A formula only opens.
  await cell(page, 2, 1).click();
  await page.locator(".k2b-ste-line-formula").click();
  await page.keyboard.type("0");
  expect(await line(page)).toBe("B3 =A1+10 | open =A1+10 | line");
  await cell(page, 0, 1).click();
  expect(await page.locator(".k2b-ste-line-formula").isDisabled()).toBe(true);
});

/** Chrome's own way to write as an input method does. */
const inputMethod = async (page: Page) => {
  const session = await page.context().newCDPSession(page);
  return {
    compose: (text: string) => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }),
    commit: (text: string) => session.send("Input.insertText", { text }),
  };
};
test.skipIf(browserName !== "chromium")("an input method keeps its word when a click changes between cell and line", async () => {
  const page = await open(small);
  const method = await inputMethod(page);
  await cell(page, 1, 1).click();
  await method.compose("に");
  await method.compose("にほ");
  expect(await line(page)).toBe("B2 にほ | over にほ | cell");
  await input(page).click({ position: { x: 200, y: 15 } });
  expect(await text(page)).toBe(small.replace("two", "にほ"));
  await method.compose("ん");
  expect(await line(page)).toBe("B2 にほん | open にほん | line");
  await page.locator(".k2b-ste-field").click({ position: { x: 11, y: 14 } });
  expect(await text(page)).toBe(small.replace("two", "にほん"));
  await page.keyboard.type("x");
  expect(await text(page)).toBe(small.replace("two", "xにほん"));
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);
  expect(await errors(page)).toEqual([]);
});

test("dictated words and a paste of several lines go where the line stands", async () => {
  const page = await open(small);
  await cell(page, 1, 0).click();
  await input(page).click({ position: { x: 200, y: 15 } });
  await page.keyboard.insertText(" spoken words");
  expect(await line(page)).toBe("A2 one spoken words | open one spoken words | line");
  await input(page).evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "1\t2\n3\t4");
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await page.waitForFunction(() => window.sharedEditorHarness.text().includes("| 3 | 4 |"));
  expect(await text(page)).toContain("| 1 | 2 | three |\n| 3 | 4 | six |");
  expect(await errors(page)).toEqual([]);
});

test("a second person in the same cell: both texts stay, and the caret stays at its letter in the line", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await input(page).click({ position: { x: 200, y: 15 } });
  await page.keyboard.type(" mine");
  await page.evaluate(() => window.sharedEditorHarness.remote(window.sharedEditorHarness.text().indexOf("two"), "theirs "));
  await page.keyboard.type("!");
  expect(await line(page)).toBe("B2 theirs two mine! | open theirs two mine! | line");
  expect(await text(page)).toBe(small.replace("two", "theirs two mine!"));
});

test("a cell that somebody deletes while a person writes in the line gives its text back", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await input(page).click({ position: { x: 200, y: 15 } });
  await page.keyboard.type(" mine");
  await page.evaluate(() => window.sharedEditorHarness.remoteStructure("deleteRow", 1));
  await page.keyboard.type(" and more");
  expect(await line(page)).toBe("idle");
  await page.waitForFunction(() => window.sharedEditorHarness.errors().some((error) => error.startsWith("recovery:")));
  expect((await errors(page)).filter((error) => error.startsWith("recovery:")).join("")).toBe("recovery:two mine and more");
  expect(await text(page)).not.toContain("mine");
});

test("an access that is taken away and given back leaves the person in their cell", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await input(page).click({ position: { x: 200, y: 15 } });
  await page.keyboard.type("1");
  await page.evaluate(() => window.sharedEditorHarness.readOnly(true));
  await page.locator(".k2b-ste-line").waitFor({ state: "hidden" });
  await page.keyboard.type("lost");
  await page.evaluate(() => window.sharedEditorHarness.readOnly(false));
  await page.keyboard.type("2");
  expect(await text(page)).toBe(small.replace("two", "two12"));
});

test.each([
  ["1440 px", desktop],
  ["390 px", phone],
] as const)("choosing a cell moves nothing at %s, in a table at the start of a text and below a title", async (_name, options) => {
  const rows = [
    ["A", "B"],
    ["one", "=A1"],
    ["three", "four"],
  ];
  const page = await open(`${table(rows)}\n\n## Title\n\n${table(rows)}\n\nAfter`, options);
  const boxes = () =>
    page.locator(".cm-line, th, td, .k2b-ste-line, .k2b-ste-table").evaluateAll((all) =>
      all.map((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return [left, top, width, height].map((value) => Math.round(value * 10) / 10).join(" ");
      }),
    );
  await settled(page);
  const before = await boxes();
  for (const index of [0, 1])
    for (const [r, c] of [
      [0, 0],
      [1, 1],
      [2, 0],
    ] as const) {
      await cell(page, r, c)
        .nth(index)
        .click({ position: { x: 4, y: 4 } });
      await settled(page);
      expect([index, r, c, ...(await boxes())]).toEqual([index, r, c, ...before]);
      await page.keyboard.type("x");
      await page.keyboard.press("Escape");
      await settled(page);
      expect([index, r, c, "typed", ...(await boxes())]).toEqual([index, r, c, "typed", ...before]);
    }
  const height = await page
    .locator(".k2b-ste-line")
    .first()
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(height).toBe(30);
});

test("until its part has loaded, the line keeps its place and typing into a cell works", async () => {
  held = new Promise((resolve) => (release = resolve));
  try {
    const context = await browser.newContext(desktop);
    const page = await context.newPage();
    collected = pageErrors(page);
    await page.goto(server.url.href, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".k2b-ste-cell");
    await page.evaluate((doc) => window.sharedEditorHarness.loadWithLine(doc), small);
    const boxes = () =>
      page
        .locator(".cm-line, th, td, .k2b-ste-line")
        .evaluateAll((all) => all.map((element) => JSON.stringify(element.getBoundingClientRect().toJSON())));
    await settled(page);
    const before = await boxes();
    await cell(page, 1, 1).click();
    await page.keyboard.type("early");
    expect(await text(page)).toBe(small.replace("two", "early"));
    expect(await line(page)).toBe("idle");
    await settled(page);
    expect(await boxes()).toEqual(before);
    release!();
    await page.waitForFunction(() => document.querySelector(".k2b-ste-line")!.hasAttribute("data-active"));
    expect(await line(page)).toBe("B2 early | over early | cell");
    await page.keyboard.type("!");
    expect(await line(page)).toBe("B2 early! | over early! | cell");
    await settled(page);
    expect(await boxes()).toEqual(before);
  } finally {
    release?.();
    held = undefined;
  }
});

const long = `Before\n\n${table([["A", "B"], ...Array.from({ length: 80 }, (_, row) => [`row ${row + 1}`, String(row)])])}\n\nAfter`;
/** Where the line and the chosen cell stand in the window. */
const places = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => element.getBoundingClientRect();
    const { activeR, activeC } = document.querySelector<HTMLElement>(".k2b-ste-table")!.dataset;
    const cell = document.querySelector(`.k2b-ste-cell[data-r="${activeR}"][data-c="${activeC}"]`);
    const line = box(document.querySelector(".k2b-ste-line")!);
    return { line: Math.round(line.top), lineEnd: line.bottom, cell: cell ? box(cell).top : NaN, cellEnd: cell ? box(cell).bottom : NaN };
  });
test.each([
  ["1440 px", desktop],
  ["390 px", phone],
] as const)("at %s the line stays at the top of a long table, and no key leads to a cell behind it", async (_name, options) => {
  const page = await open(long, options);
  await cell(page, 3, 0).click();
  await page.evaluate(() => scrollTo(0, 900));
  await settled(page);
  expect((await places(page)).line).toBe(0);
  await cell(page, 30, 1).click();
  for (let step = 0; step < 24; step++) {
    await page.keyboard.press("ArrowUp");
    await settled(page);
    const { cell, lineEnd } = await places(page);
    expect([step, cell >= lineEnd]).toEqual([step, true]);
  }
  for (let step = 0; step < 40; step++) {
    await page.keyboard.press("ArrowDown");
    await settled(page);
    const { cell, cellEnd, lineEnd } = await places(page);
    expect([step, cell >= lineEnd, cellEnd <= options.viewport!.height]).toEqual([step, true, true]);
  }
  // Without a chosen cell it goes with its table again.
  await page.evaluate(() => document.querySelector<HTMLElement>("#after-editor")!.focus({ preventScroll: true }));
  await settled(page);
  expect((await places(page)).line).toBeLessThan(0);
});

test("a press on a cell at the very top moves nothing, and the line waits until the next key", async () => {
  const page = await open(long);
  await settled(page);
  await page.evaluate(() => {
    const top = document.querySelector('.k2b-ste-cell[data-r="20"]')!.getBoundingClientRect().top;
    scrollTo(0, scrollY + top - 2);
  });
  await settled(page);
  const before = await page.evaluate(() => scrollY);
  await cell(page, 20, 1).click();
  await settled(page);
  expect(await page.evaluate(() => scrollY)).toBe(before);
  // A second press meets the cell and not the line.
  await cell(page, 20, 1).click();
  expect(await line(page)).toBe("B21 19 | open 19 | cell");
  await page.keyboard.type("!");
  await settled(page);
  const { cell: top, lineEnd, line: at } = await places(page);
  expect(at).toBe(0);
  expect(top).toBeGreaterThanOrEqual(lineEnd);
  expect(await text(page)).toContain("| row 20 | 19! |");
});

test("the keyboard of a phone does not cover the line while a person writes in it", async () => {
  const words = Array.from({ length: 14 }, (_, index) => `Line ${index + 1}`).join("\n\n");
  const page = await open(`${words}\n\n${small}\n\n${words}`, phone);
  await cell(page, 1, 1).click();
  await input(page).click();
  await settled(page);
  const keyboard = 390;
  expect((await places(page)).lineEnd).toBeGreaterThan(phone.viewport!.height - keyboard);
  // A browser under test has no keyboard. It tells a page about one in this way.
  await page.evaluate((keyboard) => {
    Object.defineProperty(visualViewport, "height", { configurable: true, get: () => innerHeight - keyboard });
    visualViewport!.dispatchEvent(new Event("resize"));
  }, keyboard);
  await settled(page);
  const { line: top, lineEnd } = await places(page);
  expect(top).toBeGreaterThanOrEqual(0);
  expect(lineEnd).toBeLessThanOrEqual(phone.viewport!.height - keyboard);
});
