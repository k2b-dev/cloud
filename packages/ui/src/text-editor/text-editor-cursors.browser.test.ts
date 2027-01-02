import { afterAll, beforeAll, expect, test } from "bun:test";
import { basename } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/text-editor-cursors.fixture";

// `yCollab` loads the cursors of other people after the editor (`patches/y-codemirror.next@0.3.6.patch`).

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let cursorPart: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [new URL("../../test/text-editor-cursors.fixture.ts", import.meta.url).pathname],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    splitting: true,
  });
  if (!build.success) throw new AggregateError(build.logs, "Cursor fixture failed to build");
  const scripts = new Map<string, string>();
  let entry = "";
  for (const output of build.outputs) {
    const path = `/${basename(output.path)}`;
    const source = await output.text();
    scripts.set(path, source);
    if (output.kind === "entry-point") entry = path;
    if (source.includes("cm-ySelectionCaretDot")) cursorPart = path;
  }
  expect(cursorPart).toBeDefined();
  expect(cursorPart).not.toBe(entry);
  const css = await Bun.file(new URL("../styles/text-editor.css", import.meta.url)).text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const script = scripts.get(new URL(request.url).pathname);
      return script !== undefined
        ? new Response(script, { headers: { "content-type": "application/javascript" } })
        : new Response(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>body{margin:24px;font-family:Arial} ${css}</style></head><body class="k2b-ui"><div id="root" class="k2b-ste-host"></div><script type="module" src="${entry}"></script></body></html>`,
            { headers: { "content-type": "text/html" } },
          );
    },
  });
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const open = async (run: (page: Page, part: { asked: () => number; arrive: () => void; fail: () => void }) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    const held: PromiseWithResolvers<boolean>[] = [];
    let now: boolean | undefined;
    let asked = 0;
    await page.route(`**${cursorPart}`, async (route) => {
      asked++;
      const answer = Promise.withResolvers<boolean>();
      if (now === undefined) held.push(answer);
      else answer.resolve(now);
      await ((await answer.promise) ? route.continue() : route.abort());
    });
    const answer = (works: boolean) => {
      now = works;
      for (const waiting of held.splice(0)) waiting.resolve(works);
    };
    // WebKit says `load` only when the part that is held here has come.
    await page.goto(server.url.href, { waitUntil: "domcontentloaded" });
    await page.locator(".cm-line").first().waitFor();
    await run(page, { asked: () => asked, arrive: () => answer(true), fail: () => answer(false) });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const cursor = (page: Page) => page.locator(".cm-ySelectionCaret");
const text = (page: Page) => page.evaluate(() => window.sharedCursors.text());
/** Where each line stands, where its letters stand, and whether it is still the element it was. */
const places = (page: Page) =>
  page.locator(".cm-line").evaluateAll((lines) =>
    lines.map((line) => {
      const box = ({ x, y, width, height }: DOMRect) => [x, y, width, height].map((value) => Math.round(value * 10) / 10);
      const words = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let end = 0;
      while (words.nextNode()) {
        // The other person's name and the signs around their caret are not the text.
        if (words.currentNode.parentElement!.closest(".cm-ySelectionCaret")) continue;
        const range = document.createRange();
        range.selectNodeContents(words.currentNode);
        end = Math.max(end, range.getBoundingClientRect().right);
      }
      const known = Reflect.has(line, "seenBefore");
      Reflect.set(line, "seenBefore", true);
      return { line: box(line.getBoundingClientRect()), end: Math.round(end * 10) / 10, known };
    }),
  );

test(
  "a cursor that is there when the text opens appears by itself, and nothing else moves",
  () =>
    open(async (page, part) => {
      await page.evaluate(() => window.sharedCursors.select(5));
      await page.keyboard.type("!");
      // Not `settled`: in WebKit it would wait for the part that is held.
      await page.waitForFunction(() => document.querySelector(".cm-line")!.textContent === "First! line");
      await places(page);
      const before = await places(page);
      expect(await cursor(page).count()).toBe(0);
      part.arrive();
      await cursor(page).waitFor({ state: "attached" });
      await settled(page);
      const after = await places(page);
      expect(after.map(({ line, known }) => ({ line, known }))).toEqual(before.map(({ line, known }) => ({ line, known })));
      // The cursor cuts the line in two, and the browser rounds both parts.
      for (const [index, { end }] of after.entries()) expect(Math.abs(end - before[index]!.end)).toBeLessThanOrEqual(1.1);
      const left = await cursor(page).evaluate((element) => {
        const range = document.createRange();
        range.setStart(element.closest(".cm-line")!, 0);
        range.setEndBefore(element);
        return range.toString();
      });
      expect(left).toBe("Second");
      await page.keyboard.type("?");
      expect(await text(page)).toBe("First!? line\nSecond line\nThird line");
      expect(await page.evaluate(() => window.sharedCursors.own())).toBe(true);
      await page.evaluate(() => window.sharedCursors.move(0, 5));
      await page.locator(".cm-ySelection", { hasText: "First" }).waitFor();
      expect(part.asked()).toBe(1);
    }),
  30_000,
);

test(
  "the cursors arrive in the middle of a composed word and leave it as it is",
  () =>
    open(async (page, part) => {
      // In another line than their cursor: CodeMirror draws nothing into the letters of an open word, and waits for its end.
      await page.evaluate(() => window.sharedCursors.select(window.sharedCursors.text().length));
      if (browserName === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
        part.arrive();
        await cursor(page).waitFor({ state: "attached" });
        await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
        await cdp.send("Input.insertText", { text: "日本" });
      } else {
        // Playwright has no input method for WebKit: the same events, with the letters that the browser writes.
        await page.evaluate(() => {
          document.activeElement!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          document.execCommand("insertText", false, "日");
        });
        part.arrive();
        await cursor(page).waitFor({ state: "attached" });
        await page.evaluate(() => {
          document.execCommand("insertText", false, "本");
          document.activeElement!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
        });
      }
      await page.keyboard.type("!");
      expect(await text(page)).toBe("First line\nSecond line\nThird line日本!");
    }),
  30_000,
);

test(
  "without the cursors a person goes on writing, and the next try brings them",
  () =>
    open(async (page, part) => {
      const failed = page.waitForEvent("requestfailed");
      part.fail();
      await failed;
      await page.evaluate(() => window.sharedCursors.select(0));
      await page.keyboard.type("My ");
      expect(await text(page)).toBe("My First line\nSecond line\nThird line");
      expect(await cursor(page).count()).toBe(0);
      part.arrive();
      await page.evaluate(() => window.sharedCursors.move(5));
      await cursor(page).waitFor({ state: "attached" });
      await page.keyboard.type("own ");
      expect(await text(page)).toBe("My own First line\nSecond line\nThird line");
      expect(await page.evaluate(() => window.sharedCursors.own())).toBe(true);
    }),
  30_000,
);
