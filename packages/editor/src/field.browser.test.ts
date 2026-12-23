import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { measureV2Layout } from "../../ui/src/v2/testing/measure-v2-layout";
import { visibleCount } from "../../ui/src/v2/testing/visible";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../ui/test/browser";
import { buildChunked } from "../test/field-chunks";

// MarkdownField (field.browser-fixture.tsx) reads formatted, and loads its editor only to edit: from a click, from the
// focus (Tab) and after a failed load with its retry. The frame keeps its place and
// height in every state and the page keeps the v2 layout rules. The editor's code is held back on its way, so the
// loading state shows. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const ORIGIN = "http://field.test";
const css = [
  // the editor's toolbar is drawn by @k2b/ui's stylesheet, as on every page that holds the field
  resolve(import.meta.dir, "../../ui/dist/styles.css"),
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
const open = async (options: { failing?: boolean; hash?: string } = {}) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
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
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; }</style></head><body class="k2-ui k2b-ui"><div id="root"></div><input id="other" aria-label="Anderes Feld"><script type="module" src="/field.browser-fixture.js"></script></body></html>`,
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
  await page.goto(`${ORIGIN}/${options.hash ?? ""}`);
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

for (const failing of [false, true]) {
  test(`the send arrow keeps a clear column and the full two to ten lines (load ${failing ? "failed" : "ready"})`, async () => {
    const { page, release, errors } = await open({ hash: "#arrow&send&md=&ph=Kommentar", failing });
    try {
      const field = page.locator(".k2-mdfield");
      const button = field.getByRole("button", { name: "Senden" });
      const geometry = () =>
        field.evaluate((root) => {
          const frame = root.getBoundingClientRect();
          const arrow = root.querySelector(".k2-mdfield-send")!;
          const box = arrow.getBoundingClientRect();
          const text = root.querySelector(".k2-mdfield-read,textarea,.k2-mdfield-edit")!;
          const area = text.getBoundingClientRect();
          return {
            fullHeight: area.height === frame.height - 2,
            inside: box.right === frame.right - 1 && box.bottom === frame.bottom - 1 && box.top >= frame.top,
            clear: area.right <= box.left,
            plain: getComputedStyle(arrow).borderWidth === "0px" && getComputedStyle(arrow).backgroundColor === "rgba(0, 0, 0, 0)",
            height: frame.height,
          };
        });
      const two = { fullHeight: true, inside: true, clear: true, plain: true, height: 66 };
      expect(await button.isDisabled()).toBe(true);
      expect(await geometry()).toEqual(two);
      expect(await field.locator(".k2-mdfield-bar, .k2-mdfield-actions").count()).toBe(0);
      await field.getByRole("textbox").focus();
      if (failing) await page.locator("[data-state=failed]").waitFor();
      else await page.locator("[data-state=loading]").waitFor();
      expect(await geometry()).toEqual(two);
      const lines = "one\ntwo\nthree\nfour\nfive\nsix";
      await page.locator("textarea").fill(lines);
      await settled(page);
      expect(await geometry()).toEqual({ ...two, height: 154 });
      release();
      if (!failing) await editing(page);
      else await page.getByText("Erneut versuchen").waitFor();
      await settled(page);
      expect(await geometry()).toEqual({ ...two, height: 154 });
      await button.click();
      expect(await page.evaluate(() => window.__k2Sent)).toBe(1);
      await page.evaluate((value) => window.__k2SetValue?.(value), lines + "\n" + lines);
      await settled(page);
      expect(await geometry()).toEqual({ ...two, height: 242 });
      expect(await field.locator("textarea, .k2-mdfield-edit").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await page.evaluate(() => window.__k2SetDisabled?.(true));
      await button.locator(".k2-mdfield-spin").waitFor();
      expect(await button.isDisabled()).toBe(true);
      expect(await geometry()).toEqual({ ...two, height: 242 });
      if (!failing) expect(errors).toEqual([]);
    } finally {
      release();
      await page.close();
    }
  }, 30_000);
}

test("a click loads the editor in the same place: the frame keeps its place and height while loading and editing", async () => {
  const { page, errors, release } = await open();
  try {
    const before = await frameBox(page);
    const words = await firstWords(page);
    // A click in the last line: the editor's caret lands there.
    const last = await page.locator(".k2-mdfield-read ol li").last().boundingBox();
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

test("by keyboard: the text is a textbox named after the field, and Tab to it starts editing without writing", async () => {
  const { page, errors, release } = await open();
  try {
    // the text is the field, with its words and structure for assistive technology
    expect(await page.getByRole("textbox", { name: "Anweisungen" }).evaluate((field) => field.className)).toBe("k2-mdfield-read");
    expect(await visibleCount(page.getByRole("listitem"))).toBe(4);
    expect(await page.getByRole("button").count()).toBe(0);
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    // the focus went on into the textarea that stands in the editor's place
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("k2-mdfield-source");
    release();
    await editing(page);
    // the focus opened the editor and wrote nothing
    expect(await page.evaluate(() => window.__k2Value)).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("typing right after the focus lands in the field: what is typed while the editor loads is the field's change at once (P1)", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.keyboard.type("Ok");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    // the host has it before the editor came, so a form counts the change
    await page.waitForFunction(() => window.__k2Value?.endsWith("Ok") === true);
    release();
    await editing(page);
    // the editor took it once, and the caret stands after it
    expect(await page.evaluate(() => window.__k2Value?.split("Ok").length)).toBe(2);
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.__k2Value?.endsWith("Ok!") === true);
    expect(await page.evaluate(() => window.__k2Value?.split("Ok").length)).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("while the editor loads, Space, Enter and Backspace edit the text, and the editor goes on from there", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.keyboard.type("Hallo");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    await page.keyboard.press("Space");
    await page.keyboard.type("Welt");
    await page.keyboard.press("Enter");
    await page.keyboard.type("xy");
    await page.keyboard.press("Backspace");
    await page.waitForFunction(() => window.__k2Value?.endsWith("Hallo Welt\nx") === true);
    release();
    await editing(page);
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.__k2Value?.endsWith("Hallo Welt\nx!") === true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a value the host sets (Discard) reaches the open editor, and the next key does not bring the old text back (P1)", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    release();
    await editing(page);
    await page.keyboard.type(" Neu");
    await page.waitForFunction(() => window.__k2Value?.endsWith(" Neu") === true);
    const discarded = await page.evaluate(() => window.__k2Value!.slice(0, -" Neu".length));
    // Discard: the host sets its stored value; the editor shows it and says nothing back
    await page.evaluate((value) => {
      window.__k2Value = undefined;
      window.__k2SetValue!(value);
    }, discarded);
    await page.waitForFunction(() => !document.querySelector(".cm-content")?.textContent?.includes("Neu"));
    expect(await page.evaluate(() => window.__k2Value)).toBeUndefined();
    await page.keyboard.type("X");
    await page.waitForFunction(() => window.__k2Value !== undefined);
    expect(await page.evaluate(() => window.__k2Value)).not.toContain("Neu");
    expect(await page.evaluate(() => window.__k2Value?.length)).toBe(discarded.length + 1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("disabled takes effect on an open editor: it takes no more input", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    release();
    await editing(page);
    await page.evaluate(() => window.__k2SetDisabled!(true));
    await page.waitForFunction(() => document.querySelector(".cm-content")?.getAttribute("contenteditable") === "false");
    await page.locator(".cm-content").click();
    await page.keyboard.type("Zu");
    expect(await page.evaluate(() => window.__k2Value)).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a field the person went on to keeps the focus when the editor comes", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    await page.locator("#other").focus();
    release();
    await page.locator(".cm-editor").waitFor();
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("other");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("maxLength holds for what is typed while the editor loads, and in the editor", async () => {
  const length = 218;
  const { page, errors, release } = await open({ hash: `#max=${length + 3}` });
  try {
    expect(await page.evaluate(() => document.querySelector(".k2-mdfield-read")?.textContent?.length ?? 0)).toBeGreaterThan(0);
    await page.keyboard.press("Tab");
    await page.keyboard.type("abcdef");
    await page.waitForFunction(() => window.__k2Value?.endsWith("abc") === true);
    expect(await page.evaluate(() => window.__k2Value?.length)).toBe(length + 3);
    release();
    await editing(page);
    await page.keyboard.type("gh");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Value?.length)).toBe(length + 3);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("typing and then settling passes, and an editor without the focus runs no blink of its hidden caret", async () => {
  const { page, errors, release } = await open();
  try {
    release();
    await page.locator(".k2-mdfield-read").click();
    await editing(page);
    await page.keyboard.type("xy");
    await settled(page);
    // CodeMirror restarts the blink on each change of the selection by switching the cursor layer's inline animation
    // between cm-blink and cm-blink2; only a focused editor makes it endless. Without the focus it would be a finite
    // 1.2 s animation each time, which settled() rightly waits for, as WebKit showed (#5501).
    await page.locator("#other").focus();
    await page.waitForFunction(() => document.querySelector(".cm-editor.cm-focused") === null);
    const blinks = await page.evaluate(() => {
      const layer = document.querySelector<HTMLElement>(".cm-cursorLayer")!;
      for (const name of ["cm-blink2", "cm-blink"]) layer.style.animationName = name;
      return layer.getAnimations().map((animation) => animation.effect?.getComputedTiming().endTime ?? null);
    });
    expect(blinks).toEqual([]);
    await settled(page);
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
    // the text stays, as a plain field the person can go on writing in
    expect(await page.locator(".k2-mdfield-source").inputValue()).toContain("**Prüfe jedes Angebot, bevor es rausgeht.**");
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.__k2Value?.includes("!") === true);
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

test("390 px: a failed load's words and retry take the bar whole, the formats give way", async () => {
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
/** Where each block's first words stand, read or written, and where a numbered item's number starts. */
const blockPlaces = (page: Page) =>
  page.evaluate(() => {
    const read = document.querySelector<HTMLElement>(".k2-mdfield-read");
    const root = read ?? document.querySelector<HTMLElement>(".k2-mdfield-edit .cm-content")!;
    const box = (node: Node, start: number, end: number) => {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const rect = range.getBoundingClientRect();
      return { left: Math.round(rect.left * 2) / 2, top: Math.round(rect.top * 2) / 2 };
    };
    const words: Record<string, { left: number; top: number }> = {};
    for (const probe of ["Prüfe", "Preise", "Gültigkeit", "Montage", "Danach", "Lieber", "Kunde"]) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(probe);
        if (at < 0) continue;
        words[probe] = box(node, at, at + 3);
        break;
      }
    }
    // A number: read, the list marker ends where the item's text starts (it cannot be measured itself, so its width
    // is that of the same words in the item's type); written, the hanging marker's first letter.
    const numbers: number[] = [];
    if (read) {
      for (const [index, item] of Array.from(read.querySelectorAll<HTMLElement>("ol > li")).entries()) {
        const probe = document.createElement("span");
        probe.textContent = `${index + 1}. `;
        probe.style.whiteSpace = "pre";
        item.prepend(probe);
        const width = probe.getBoundingClientRect().width;
        probe.remove();
        numbers.push(Math.round((item.getBoundingClientRect().left - width) * 2) / 2);
      }
    } else {
      for (const mark of Array.from(root.querySelectorAll<HTMLElement>(".k2-mdfield-marker"))) {
        const text = document.createTreeWalker(mark, NodeFilter.SHOW_TEXT).nextNode();
        if (text && /^\d/.test(text.textContent!)) numbers.push(box(text, 0, 1).left);
      }
    }
    return { words, numbers };
  });

const near = (written: Record<string, number>, read: Record<string, number>) =>
  Object.fromEntries(Object.entries(read).map(([key, value]) => [key, Math.abs((written[key] ?? Number.NaN) - value) <= 1]));

test("every block's first line stands where it was read: paragraph, numbered items with their numbers, heading, quote, bullet", async () => {
  const { page, errors, release } = await open();
  try {
    const read = await blockPlaces(page);
    expect(Object.keys(read.words)).toHaveLength(7);
    expect(read.numbers).toHaveLength(3);
    // The caret at the end of the third item: every other line shows its formatting as away from the caret, the
    // bullet included.
    const last = await page.locator(".k2-mdfield-read ol li").last().boundingBox();
    await page.mouse.click(last!.x + last!.width - 4, last!.y + last!.height / 2);
    release();
    await editing(page);
    await settled(page);
    expect(await page.locator(".k2-mdfield-edit .k2b-ste-bullet").count()).toBe(1);
    const written = await blockPlaces(page);
    const lefts = (places: typeof read) => Object.fromEntries(Object.entries(places.words).map(([key, place]) => [key, place.left]));
    const tops = (places: typeof read) => Object.fromEntries(Object.entries(places.words).map(([key, place]) => [key, place.top]));
    const all = (places: typeof read) => Object.fromEntries(Object.keys(places.words).map((key) => [key, true]));
    expect({ read: read.words, written: written.words, left: near(lefts(written), lefts(read)) }).toMatchObject({ left: all(read) });
    expect({ read: read.words, written: written.words, top: near(tops(written), tops(read)) }).toMatchObject({ top: all(read) });
    expect({
      read: read.numbers,
      written: written.numbers,
      near: written.numbers.map((left, index) => Math.abs(left - read.numbers[index]!) <= 1),
    }).toMatchObject({
      near: [true, true, true],
    });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("while the editor loads, a value the host sets reaches the text, and typing goes on from it", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    await page.keyboard.type(" eins");
    await page.waitForFunction(() => window.__k2Value?.endsWith(" eins") === true);
    // Discard while loading: the host sets its stored value
    await page.evaluate(() => window.__k2SetValue!("Neu gesetzt."));
    expect(await page.locator(".k2-mdfield-source").inputValue()).toBe("Neu gesetzt.");
    await page.locator(".k2-mdfield-source").press("End");
    await page.keyboard.type(" zwei");
    await page.waitForFunction(() => window.__k2Value === "Neu gesetzt. zwei");
    release();
    await editing(page);
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.__k2Value === "Neu gesetzt. zwei!");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("two fields on one page: each keeps its own text, caret and focus while the shared editor code loads", async () => {
  const { page, errors, release } = await open({ hash: "#two" });
  try {
    await page.getByRole("textbox", { name: "Anweisungen" }).click();
    await page.getByRole("status").first().waitFor();
    // the person goes on to the second field before the code is here
    await page.getByRole("textbox", { name: "Notizen" }).click();
    await page.keyboard.type(" Mehr");
    await page.waitForFunction(() => window.__k2Value2?.endsWith(" Mehr") === true);
    expect(await page.evaluate(() => window.__k2Value)).toBeUndefined();
    release();
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length === 2);
    await settled(page);
    // the focus stays in the second field, the caret after what was typed
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-mdfield")?.textContent?.includes("Zweites Feld"))).toBe(true);
    await page.keyboard.type("!");
    await page.waitForFunction(() => window.__k2Value2 === "Zweites Feld. Mehr!");
    expect(await page.evaluate(() => window.__k2Value)).toBeUndefined();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a composition that runs when the editor's code comes keeps the textarea until it ends", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    const source = page.locator(".k2-mdfield-source");
    await source.dispatchEvent("compositionstart", { data: "" });
    await source.dispatchEvent("compositionupdate", { data: "か" });
    const code = page.waitForResponse((response) => later.has(new URL(response.url()).pathname.slice(1)));
    release();
    // the code is here, but the composition runs: the textarea stays
    await code;
    await settled(page);
    expect(await page.locator(".cm-editor").count()).toBe(0);
    expect(await source.count()).toBe(1);
    await source.dispatchEvent("compositionend", { data: "か" });
    await editing(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a link in an editable field starts editing where it was clicked; a field that cannot be edited keeps it a link", async () => {
  const md = encodeURIComponent("Siehe [die Preisliste](https://x.test/liste) für alles.");
  // the page notes whether the field kept the link from opening, and keeps the test page itself in place
  const watch = (page: Page) =>
    page.evaluate(() =>
      document.addEventListener("click", (event) => {
        document.body.dataset.prevented = String(event.defaultPrevented);
        event.preventDefault();
      }),
    );
  const editable = await open({ hash: `#md=${md}` });
  try {
    await watch(editable.page);
    await editable.page.getByRole("link", { name: "die Preisliste" }).click();
    await editable.page.locator(".k2-mdfield-source").waitFor();
    expect(await editable.page.evaluate(() => document.body.dataset.prevented)).toBe("true");
    // the caret stands in the link's words, never in its address
    const caret = await editable.page.locator(".k2-mdfield-source").evaluate((field) => (field as HTMLTextAreaElement).selectionStart);
    const text = decodeURIComponent(md);
    expect(caret).toBeGreaterThan(text.indexOf("["));
    expect(caret).toBeLessThanOrEqual(text.indexOf("]"));
    expect(editable.errors).toEqual([]);
  } finally {
    await editable.page.close();
  }
  const fixed = await open({ hash: `#off&md=${md}` });
  try {
    await watch(fixed.page);
    await fixed.page.getByRole("link", { name: "die Preisliste" }).click();
    expect(await fixed.page.evaluate(() => document.body.dataset.prevented)).toBe("false");
    expect(await fixed.page.locator(".k2-mdfield-source").count()).toBe(0);
  } finally {
    await fixed.page.close();
  }
}, 30_000);

test("a click puts the caret where it pointed only when its words stand once in the Markdown; else at the end of the text", async () => {
  const markdown = "Erster Absatz mit [Liste](https://x.test/liste_(2026)) darin.\n\nfoofoo **foo** bar.";
  const { page } = await open({ hash: `#md=${encodeURIComponent(markdown)}` });
  try {
    // "Erster Absatz mit " stands once: the caret goes where the click pointed, at its start
    const first = await page.getByText("Erster Absatz mit", { exact: false }).first().boundingBox();
    await page.mouse.click(first!.x + 1, first!.y + first!.height / 2);
    await page.locator(".k2-mdfield-source, .cm-editor").first().waitFor();
    const caret = async () =>
      page.evaluate(() => {
        const source = document.querySelector<HTMLTextAreaElement>(".k2-mdfield-source");
        return source ? source.selectionStart : -1;
      });
    expect(await caret()).toBe(0);
  } finally {
    await page.close();
  }
  const again = await open({ hash: `#md=${encodeURIComponent(markdown)}` });
  try {
    // the bold "foo" stands three times in the Markdown ("foofoo", "**foo**"): the caret goes to the end
    await again.page.locator(".k2-mdfield-read strong").click();
    await again.page.locator(".k2-mdfield-source").waitFor();
    expect(await again.page.locator(".k2-mdfield-source").evaluate((field) => (field as HTMLTextAreaElement).selectionStart)).toBe(
      markdown.length,
    );
  } finally {
    await again.page.close();
  }
}, 30_000);

/** Where the first line of text starts, read, in the textarea while loading, or written: the top of its line box. */
const firstLineTop = (page: Page) =>
  page.evaluate(() => {
    const source = document.querySelector<HTMLTextAreaElement>(".k2-mdfield-source");
    if (source) {
      const style = getComputedStyle(source);
      return (
        source.getBoundingClientRect().top +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.paddingTop) -
        source.scrollTop
      );
    }
    const line = document.querySelector(".k2-mdfield-read .k2-prose > :first-child, .k2-mdfield-edit .cm-line");
    return line!.getBoundingClientRect().top;
  });

test("from reading to the textarea while loading to the editor, the first line stays at its height and the field keeps its size", async () => {
  const { page, errors, release } = await open();
  try {
    const before = await frameBox(page);
    const top = await firstLineTop(page);
    // by keyboard: the caret goes to the end, below the visible lines; the text does not scroll to it
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    await settled(page);
    expect(Math.abs((await firstLineTop(page)) - top)).toBeLessThanOrEqual(1);
    expect(await frameBox(page)).toEqual(before);
    release();
    await editing(page);
    await settled(page);
    expect(Math.abs((await firstLineTop(page)) - top)).toBeLessThanOrEqual(1);
    expect(await frameBox(page)).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("the pointer over the field loads the editor's code ahead: a click then opens the editor at once, without the textarea", async () => {
  const { page, errors, release, asked } = await open();
  try {
    await page.locator(".k2-mdfield-read").hover();
    await settled(page);
    expect(asked()).toBeGreaterThan(0);
    const code = page.waitForResponse((response) => later.has(new URL(response.url()).pathname.slice(1)));
    release();
    await code;
    await settled(page);
    // notes any textarea that comes, however briefly
    await page.evaluate(() =>
      new MutationObserver(() => {
        if (document.querySelector(".k2-mdfield-source")) document.body.dataset.sawSource = "yes";
      }).observe(document.body, { childList: true, subtree: true }),
    );
    const last = await page.locator(".k2-mdfield-read ol li").last().boundingBox();
    await page.mouse.click(last!.x + last!.width - 4, last!.y + last!.height / 2);
    await editing(page);
    expect(await page.evaluate(() => document.body.dataset.sawSource)).toBeUndefined();
    expect(await page.locator(".k2-mdfield-source").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

/** A long text, scrolled down in the read view by `by` pixels. */
const longText = Array.from({ length: 30 }, (_, line) => `Zeile ${line + 1} mit etwas Text.`).join("\n\n");
const scrollRead = (page: Page, by: number) =>
  page.evaluate((top) => {
    document.querySelector(".k2-mdfield-read")!.scrollTop = top;
  }, by);
const editorScroll = (page: Page) => page.evaluate(() => document.querySelector(".k2-mdfield-edit")!.scrollTop);

test("scrolled down, the text stays scrolled into the editor: through the textarea, and at once after loading ahead", async () => {
  const slow = await open({ hash: `#md=${encodeURIComponent(longText)}` });
  try {
    await scrollRead(slow.page, 240);
    await slow.page.keyboard.press("Tab");
    await slow.page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    expect(Math.abs((await slow.page.locator(".k2-mdfield-source").evaluate((field) => field.scrollTop)) - 240)).toBeLessThanOrEqual(1);
    slow.release();
    await editing(slow.page);
    await settled(slow.page);
    expect(Math.abs((await editorScroll(slow.page)) - 240)).toBeLessThanOrEqual(1);
  } finally {
    await slow.page.close();
  }
  const ahead = await open({ hash: `#md=${encodeURIComponent(longText)}` });
  try {
    await ahead.page.locator(".k2-mdfield-read").hover();
    const code = ahead.page.waitForResponse((response) => later.has(new URL(response.url()).pathname.slice(1)));
    ahead.release();
    await code;
    await settled(ahead.page);
    await scrollRead(ahead.page, 240);
    await ahead.page.getByText("Zeile 12 mit", { exact: false }).click();
    await editing(ahead.page);
    await settled(ahead.page);
    expect(Math.abs((await editorScroll(ahead.page)) - 240)).toBeLessThanOrEqual(1);
  } finally {
    await ahead.page.close();
  }
}, 30_000);

test("a caret at the very start of the second field stays there", async () => {
  const { page, errors, release } = await open({ hash: "#two" });
  try {
    const words = await page.getByText("Zweites Feld.").boundingBox();
    await page.mouse.click(words!.x + 1, words!.y + words!.height / 2);
    await page.locator(".k2-mdfield-source").waitFor();
    await page.keyboard.type("X");
    await page.waitForFunction(() => window.__k2Value2 === "XZweites Feld.");
    release();
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length >= 1);
    await settled(page);
    await page.keyboard.type("Y");
    await page.waitForFunction(() => window.__k2Value2 === "XYZweites Feld.");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("the field reports each change once: nothing when it mounts, starts, swaps or follows the host", async () => {
  const { page, errors, release } = await open();
  try {
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    expect(await page.evaluate(() => window.__k2Changes)).toBeUndefined();
    await page.keyboard.type("a");
    await page.waitForFunction(() => window.__k2Changes === 1);
    release();
    await editing(page);
    await settled(page);
    expect(await page.evaluate(() => window.__k2Changes)).toBe(1);
    await page.keyboard.type("b");
    await page.waitForFunction(() => window.__k2Value?.endsWith("ab") === true);
    expect(await page.evaluate(() => window.__k2Changes)).toBe(2);
    // the host sets its value: the editor follows and says nothing back
    await page.evaluate(() => window.__k2SetValue!("Neu."));
    await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent === "Neu.");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Changes)).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

/** Each inline code's width, read or written, and how high its paragraph stands (its number of lines). */
const codeWidths = (page: Page) =>
  page.evaluate(() => {
    const read = document.querySelector(".k2-mdfield-read p");
    const codes = read ? [...read.querySelectorAll("code")] : [...document.querySelectorAll(".k2-mdfield-edit .cm-content .k2b-ste-code")];
    const block = read ?? document.querySelector(".k2-mdfield-edit .cm-line")!;
    return {
      widths: codes.map((code) => Math.round(code.getBoundingClientRect().width * 2) / 2),
      height: Math.round(block.getBoundingClientRect().height),
    };
  });

// Code reads in Prose's mono face at the size of the text, without a fill; the editor wrote it smaller and padded, so a
// paragraph with code wrapped elsewhere once the editor came.
test("inline code is as wide written as read, so a paragraph with code keeps its lines when the editor comes", async () => {
  const md =
    "Setze `retries` auf `3`, `backoff` auf `exponential` und `timeoutMs` auf `10000`, bevor du die Liste neu lädst, damit die Einstellung für `webhook.delivery` greift und der Dienst sie beim nächsten Lauf mit `--dry-run` prüft. Ende";
  const { page, errors, release } = await open({ hash: `#md=${encodeURIComponent(md)}` });
  try {
    const read = await codeWidths(page);
    expect(read.widths).toHaveLength(8);
    expect(read.height).toBeGreaterThan(22);
    // by keyboard: the caret goes to the end, after the last code, so every code mark stays hidden
    await page.keyboard.press("Tab");
    release();
    await editing(page);
    await settled(page);
    expect(await codeWidths(page)).toEqual(read);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("composer actions insert once at the selection before, during and after loading and respect the field limit", async () => {
  const { page, errors, release } = await open({ hash: "#actions&md=Text&max=6" });
  try {
    const action = page.getByRole("button", { name: "Insert @" });
    const read = await frameBox(page);
    expect(await page.locator(".k2-mdfield-bar").count()).toBe(0);
    await action.click();
    const source = page.locator(".k2-mdfield-source");
    expect(await source.inputValue()).toBe("Text@");
    await source.evaluate((field) => (field as HTMLTextAreaElement).setSelectionRange(1, 3));
    await action.click();
    expect(await source.inputValue()).toBe("T@t@");
    await settled(page);
    expect(await frameBox(page)).toEqual(read);
    release();
    await editing(page);
    await action.click();
    expect(await page.evaluate(() => window.__k2Value)).toBe("T@@t@");
    await page.keyboard.type("X");
    expect(await page.evaluate(() => window.__k2Value)).toBe("T@@Xt@");
    await action.click();
    expect(await page.evaluate(() => window.__k2Value)).toBe("T@@Xt@");
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.activeElement?.className)).toContain("cm-content");
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("X");
    await action.click();
    expect(await page.evaluate(() => window.__k2Value)).toBe("T@@@t@");
    await page.evaluate(() => window.__k2SetDisabled!(true));
    await action.click();
    expect(await page.evaluate(() => window.__k2Value)).toBe("T@@@t@");
    await settled(page);
    expect(await frameBox(page)).toEqual(read);
    expect(await page.locator(".k2-mdfield-bar").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    release();
    await page.close();
  }
}, 30_000);

test("onSubmit: Ctrl or Cmd with Enter sends while the editor loads and in the editor; Enter alone is a new line", async () => {
  const { page, errors, release } = await open({ hash: "#send&md=Hallo" });
  try {
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    await page.keyboard.press("ControlOrMeta+Enter");
    expect(await page.evaluate(() => [window.__k2Sent, window.__k2Value])).toEqual([1, undefined]);
    release();
    await editing(page);
    await page.keyboard.press("ControlOrMeta+Enter");
    expect(await page.evaluate(() => [window.__k2Sent, window.__k2Value])).toEqual([2, undefined]);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__k2Value === "Hallo\n");
    expect(await page.evaluate(() => window.__k2Sent)).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// A phone zooms into a field whose type is smaller than 16 px; the field keeps 16 px there read, in the textarea while
// the editor loads, and in the editor, with lines of 22 px, so the frame keeps its height. A wide window keeps Prose's 14.
test("390 px: the text is 16 px read, while loading and in the editor, and the frame keeps its height", async () => {
  const { page, errors, release } = await open();
  try {
    const type = (selector: string) =>
      page.evaluate((target) => {
        const style = getComputedStyle(document.querySelector(target)!);
        return [style.fontSize, style.lineHeight];
      }, selector);
    expect(await type(".k2-mdfield-read .k2-prose")).toEqual(["14px", "22px"]);
    await page.setViewportSize({ width: 390, height: 700 });
    await settled(page);
    const before = await frameBox(page);
    expect(await type(".k2-mdfield-read .k2-prose")).toEqual(["16px", "22px"]);
    await page.keyboard.press("Tab");
    await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
    expect(await type(".k2-mdfield-source")).toEqual(["16px", "22px"]);
    release();
    await editing(page);
    await settled(page);
    expect(await type(".k2-mdfield-edit .cm-content")).toEqual(["16px", "22px"]);
    expect(await frameBox(page)).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

/** The bar's row and each format sign in it: where it stands and its tone, idle or with the editor. */
const barSigns = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".k2-mdfield-bar")!.getBoundingClientRect();
    const signs = [...document.querySelectorAll<HTMLElement>(".k2-mdfield-bar i.ti")]
      .filter((sign) => sign.getClientRects().length > 0)
      .map((sign) => {
        const box = sign.getBoundingClientRect();
        return {
          x: Math.round(box.left + box.width / 2),
          y: Math.round(box.top + box.height / 2),
          color: getComputedStyle(sign).color,
          size: getComputedStyle(sign).fontSize,
          pressed: sign.closest("button")?.getAttribute("aria-pressed") === "true",
        };
      });
    return { bar: { top: Math.round(bar.top), height: Math.round(bar.height) }, signs };
  });

// The bar stands before the editor comes as the editor draws it: a live field, not a switched-off one, and nothing in
// it moves or changes its tone when the editor comes (the formats the caret stands in are pressed, so they are left out).
test("idle and with the editor the bar is one row: the same height, each format in the same place, size and tone", async () => {
  const { page, errors, release } = await open();
  try {
    const before = await frameBox(page);
    const idle = await barSigns(page);
    expect(idle.signs).toHaveLength(10);
    release();
    await page.keyboard.press("Tab");
    await editing(page);
    await settled(page);
    const loaded = await barSigns(page);
    expect(loaded.bar).toEqual(idle.bar);
    expect(loaded.signs.map(({ x, y, size }) => ({ x, y, size }))).toEqual(idle.signs.map(({ x, y, size }) => ({ x, y, size })));
    const unpressed = loaded.signs.filter((sign) => !sign.pressed).map((sign) => sign.color);
    expect(unpressed.length).toBeGreaterThan(5);
    expect(new Set([...unpressed, ...idle.signs.map((sign) => sign.color)]).size).toBe(1);
    expect(await frameBox(page)).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// An empty field says its placeholder in the tone of every v2 field's, the same before and after the editor comes.
for (const width of [1024, 390])
  test(`${width} px: an empty field's placeholder has one tone and size, read, while loading and in the editor`, async () => {
    const { page, errors, release } = await open({ hash: "#md=&ph=Kurz beschreiben" });
    try {
      await page.setViewportSize({ width, height: 700 });
      await settled(page);
      const tone = (selector: string, pseudo?: string) =>
        page.evaluate(
          ([target, element]) => {
            const style = getComputedStyle(document.querySelector(target!)!, element);
            return [style.color, style.fontSize];
          },
          [selector, pseudo] as const,
        );
      const read = await tone(".k2-mdfield-empty");
      expect(await page.locator(".k2-mdfield-empty").textContent()).toBe("Kurz beschreiben");
      await page.keyboard.press("Tab");
      await page.getByRole("status").getByText("Editor wird geladen …").waitFor();
      expect(await tone(".k2-mdfield-source", "::placeholder")).toEqual(read);
      release();
      await editing(page);
      expect(await tone(".k2-mdfield-edit .cm-placeholder")).toEqual(read);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

// A click gives the text the focus before the click itself comes: the caret goes where the click pointed, not to the
// end as from Tab, and what is typed at once, before the editor's code is here, is in the field.
test("a click and typing at once: the caret stands where the click pointed, and every key is in the field", async () => {
  const { page, errors, release } = await open({ hash: "#two" });
  try {
    // in the first word: its paragraph is as wide as the field, the words are not
    const words = await page.getByText("Zweites Feld.").boundingBox();
    await page.mouse.click(words!.x + 20, words!.y + words!.height / 2);
    await page.keyboard.type("123");
    await page.waitForFunction(() => window.__k2Value2?.includes("123") === true);
    const typed = await page.evaluate(() => window.__k2Value2!);
    expect(typed.endsWith("123")).toBe(false);
    expect(typed.replace("123", "")).toBe("Zweites Feld.");
    release();
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length >= 1);
    await settled(page);
    expect(await page.evaluate(() => window.__k2Value2)).toBe(typed);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
