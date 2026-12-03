import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { measureV2Layout } from "../../ui/src/v2/testing/measure-v2-layout";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../ui/test/browser";
import { buildChunked } from "../test/field-chunks";

// MarkdownField (field.browser-fixture.tsx) reads formatted, and loads its editor only to edit: from a click, from the
// keyboard (Tab, then Enter or a typed key) and after a failed load with its retry. The frame keeps its place and
// height in every state and the page keeps the v2 layout rules. The editor's code is held back on its way, so the
// loading state shows. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const ORIGIN = "http://field.test";
const css = [
  resolve(import.meta.dir, "../../ui/src/v2/v2.css"),
  resolve(import.meta.dir, "../../ui/src/styles/text-editor.css"),
  resolve(import.meta.dir, "field.css"),
]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

let browser: Browser;
let files: Map<string, string>;
let later: Set<string>;
beforeAll(async () => {
  const built = await buildChunked([resolve(import.meta.dir, "field.browser-fixture.tsx")]);
  files = built.files;
  later = built.dynamicOnly("field.browser-fixture.js");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/**
 * The page, with the editor's code held until `release`. While `failing`, every request for that code fails, as on a
 * lost connection, until `heal`.
 */
const open = async (options: { failing?: boolean } = {}) => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  let failing = options.failing ?? false;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "") {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; }</style></head><body class="k2-ui k2b-ui"><div id="root"></div><script type="module" src="/field.browser-fixture.js"></script></body></html>`,
      });
    }
    const code = files.get(name);
    if (code === undefined) return route.fulfill({ status: 404, body: "" });
    if (later.has(name)) {
      asked++;
      if (failing) return route.abort("failed");
      await held;
    }
    return route.fulfill({ contentType: "text/javascript", body: code });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  const heal = () => {
    failing = false;
  };
  return { page, errors, release, heal, asked: () => asked };
};

const frameBox = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector(".k2-mdfield")!.getBoundingClientRect();
    return { top: box.top, height: box.height };
  });
/** Where the first words stand, read or written: the box of the text's first letters. */
const firstWords = (page: Page) =>
  page.evaluate(() => {
    const text = document.querySelector(".k2-mdfield-read, .k2-mdfield-edit .cm-content")!;
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.textContent?.includes("Prüfe") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
    const node = walker.nextNode()!;
    const range = document.createRange();
    const start = node.textContent!.indexOf("Prüfe");
    range.setStart(node, start);
    range.setEnd(node, start + 5);
    const box = range.getBoundingClientRect();
    return { left: Math.round(box.left), top: Math.round(box.top), height: Math.round(box.height) };
  });
/** Waits until the focus is in the editor; says what stands there instead when it never comes. */
const editing = async (page: Page) => {
  try {
    await page.waitForFunction(() => document.activeElement?.closest(".cm-editor") !== null);
  } catch (error) {
    const seen = await page.evaluate(() => ({
      state: document.querySelector(".k2-mdfield")?.getAttribute("data-state"),
      editors: document.querySelectorAll(".cm-editor").length,
      focus: document.activeElement?.outerHTML.slice(0, 200),
    }));
    throw new Error(`not editing: ${JSON.stringify(seen)}; page errors: ${JSON.stringify(pageErrors(page))}`, { cause: error });
  }
};

test("the first picture reads formatted, holds no editor, and keeps the v2 layout rules", async () => {
  const { page, errors, asked } = await open();
  try {
    expect(await page.locator(".k2-mdfield-read strong").textContent()).toBe("Prüfe jedes Angebot, bevor es rausgeht.");
    expect(await page.locator(".k2-mdfield-read ol li").count()).toBe(3);
    expect(await page.locator(".cm-editor").count()).toBe(0);
    expect(asked()).toBe(0);
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a click loads the editor in the same place: the frame keeps its place and height while loading and editing", async () => {
  const { page, errors, release } = await open();
  try {
    const before = await frameBox(page);
    const words = await firstWords(page);
    // A click in the last line: the editor's caret lands there.
    const last = await page.locator(".k2-mdfield-read li").last().boundingBox();
    await page.mouse.click(last!.x + last!.width - 4, last!.y + last!.height / 2);
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    expect(await frameBox(page)).toEqual(before);
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
    release();
    await editing(page);
    expect(await frameBox(page)).toEqual(before);
    // The first words stay where they were read, at the same size.
    expect(await firstWords(page)).toEqual(words);
    expect(await page.evaluate(() => window.getSelection()?.anchorNode?.parentElement?.closest(".cm-line")?.textContent)).toContain(
      "Montage",
    );
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
    // What the person writes reaches the page.
    await page.keyboard.type(" Neu");
    await page.waitForFunction(() => window.__k2Value?.includes(" Neu") === true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("by keyboard: Tab reaches the field and Enter opens the editor in it", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.classList.contains("k2-mdfield-read"))).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
      "Anweisungen, Markdown. Enter zum Bearbeiten.",
    );
    await page.keyboard.press("Enter");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    release();
    await editing(page);
    // Enter opened the editor and wrote nothing.
    expect(await page.evaluate(() => window.__k2Value)).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("by keyboard: typing on the field opens the editor, and the keys typed while it loads arrive in it", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.keyboard.type("Ok");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    release();
    await editing(page);
    await page.waitForFunction(() => window.__k2Value?.endsWith("Ok") === true);
    // The caret stands after them: the next key follows.
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.__k2Value?.endsWith("Ok!") === true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a failed load says so in the bar, keeps the text, the place and the height, and its retry loads the editor", async () => {
  const { page, errors, release, heal, asked } = await open({ failing: true });
  try {
    const before = await frameBox(page);
    await page.locator(".k2-mdfield-read").click();
    await page.getByRole("alert").getByText("Nicht geladen").waitFor();
    expect(await frameBox(page)).toEqual(before);
    expect(await page.locator(".k2-mdfield-read strong").textContent()).toBe("Prüfe jedes Angebot, bevor es rausgeht.");
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
    const failed = asked();
    heal();
    release();
    await page.getByRole("button", { name: "Erneut versuchen" }).click();
    await editing(page);
    expect(asked()).toBeGreaterThan(failed);
    expect(await frameBox(page)).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("390 px: a failed load's words and retry take the bar whole, the dimmed formats give way", async () => {
  const { page, errors } = await open({ failing: true });
  try {
    await page.setViewportSize({ width: 390, height: 700 });
    await settled(page);
    const before = await frameBox(page);
    await page.locator(".k2-mdfield-read").click();
    await page.getByRole("alert").getByText("Nicht geladen").waitFor();
    const bar = await page.evaluate(() => {
      const frame = document.querySelector(".k2-mdfield")!.getBoundingClientRect();
      const note = document.querySelector(".k2-mdfield-note")!.getBoundingClientRect();
      const formats = document.querySelector(".k2-mdfield-formats")!.getClientRects().length;
      return { formats, inside: note.left >= frame.left && note.right <= frame.right };
    });
    expect(bar).toEqual({ formats: 0, inside: true });
    expect(await frameBox(page)).toEqual(before);
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
