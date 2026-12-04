import { afterAll, beforeAll, expect, test } from "bun:test";
import { basename } from "node:path";
import type { Browser, Page } from "playwright";
import { browserTestConditions, launchBrowser, pageErrors } from "../../test/browser";
import type {} from "../../test/clipboard-grid.fixture";
import type {} from "../../test/text-editor-browser-harness";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let sanitizerPath: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [
      new URL("../../test/text-editor-browser-harness.ts", import.meta.url).pathname,
      new URL("../../test/clipboard-grid.fixture.ts", import.meta.url).pathname,
    ],
    target: "browser",
    conditions: browserTestConditions,
    format: "esm",
    splitting: true,
  });
  if (!build.success) throw new AggregateError(build.logs);
  const scripts = new Map<string, string>();
  let entry = "";
  let gridEntry = "";
  for (const output of build.outputs) {
    const path = `/${basename(output.path)}`;
    const source = await output.text();
    scripts.set(path, source);
    if (output.kind === "entry-point") {
      if (path.includes("clipboard-grid")) gridEntry = path;
      else entry = path;
    }
    if (source.includes("function createDOMPurify")) sanitizerPath = path;
  }
  expect(sanitizerPath).toBeDefined();
  expect(sanitizerPath).not.toBe(entry);
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      const source = scripts.get(path);
      return source !== undefined
        ? new Response(source, { headers: { "content-type": "application/javascript" } })
        : new Response(
            `<!doctype html><html><body><div id="root"></div><script type="module" src="${path === "/grid" ? gridEntry : entry}"></script></body></html>`,
            {
              headers: { "content-type": "text/html" },
            },
          );
    },
  });
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const paste = (page: Page, html = "<b>pasted</b>", pendingSelection = false) =>
  page.evaluate(
    ({ html, pendingSelection }) => {
      const data = new DataTransfer();
      data.setData("text/plain", "pasted");
      if (html) data.setData("text/html", html);
      const selection = document.getSelection();
      if (pendingSelection) {
        selection!.selectAllChildren(document.activeElement!);
        selection!.collapseToEnd();
      }
      const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      Reflect.set(window, "clipboardRangeBeforeLoad", range);
      const before = { caret: window.sharedEditorHarness?.caret(), start: range?.startOffset, end: range?.endOffset };
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
      return before;
    },
    { html, pendingSelection },
  );

for (const outcome of [
  "pending-selection",
  "apply",
  "peer-edit",
  "typing",
  "selection-change",
  "programmatic-selection",
  "focus-change",
  "disposed",
  "read-only",
  "load-failure",
] as const) {
  test(`deferred HTML paste: ${outcome}`, async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = pageErrors(page);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested!: () => void;
    const request = new Promise<void>((resolve) => {
      requested = resolve;
    });
    await page.route(`**${sanitizerPath}`, async (route) => {
      requested();
      await blocked;
      if (outcome === "load-failure") await route.abort();
      else await route.continue();
    });
    try {
      await page.goto(server.url.href);
      const cell = page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]');
      await cell.click();
      await page.keyboard.press("End");
      if (outcome === "pending-selection") {
        await page.keyboard.press("Home");
        await page.waitForFunction(() => window.sharedEditorHarness.caret() === window.sharedEditorHarness.text().indexOf("Paper"));
      }
      const beforePaste = await paste(page, "<b>pasted</b>", outcome === "pending-selection");
      if (outcome === "pending-selection")
        expect(beforePaste.caret).toBe(await page.evaluate(() => window.sharedEditorHarness.text().indexOf("Paper")));
      await request;
      expect(await page.evaluate(() => window.sharedEditorHarness.text())).not.toContain("pasted");
      if (outcome === "peer-edit") await page.evaluate(() => window.sharedEditorHarness.remote(0, "peer "));
      if (outcome === "typing") await page.keyboard.type("later");
      if (outcome === "selection-change") await page.keyboard.press("Home");
      if (outcome === "programmatic-selection") await page.evaluate(() => window.sharedEditorHarness.selection(0));
      if (outcome === "focus-change")
        await page.evaluate(() => {
          const button = document.createElement("button");
          button.textContent = "Other control";
          document.body.append(button);
          button.focus();
        });
      if (outcome === "disposed") await page.evaluate(() => window.sharedEditorHarness.load("Replacement"));
      if (outcome === "read-only") await page.evaluate(() => window.sharedEditorHarness.readOnly(true));
      release();
      if (outcome === "apply" || outcome === "pending-selection" || outcome === "peer-edit" || outcome === "typing") {
        await page.waitForFunction(
          () => window.sharedEditorHarness.text().includes("pasted") || window.sharedEditorHarness.errors().length > 0,
        );
        const afterPaste = await page.evaluate(() => {
          const selection = document.getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          const previous: Range | null = Reflect.get(window, "clipboardRangeBeforeLoad");
          return {
            caret: window.sharedEditorHarness.caret(),
            start: range?.startOffset,
            end: range?.endOffset,
            sameStart: range?.startContainer === previous?.startContainer,
            sameEnd: range?.endContainer === previous?.endContainer,
            errors: window.sharedEditorHarness.errors(),
          };
        });
        expect(afterPaste.errors, JSON.stringify({ beforePaste, afterPaste })).toEqual([]);
        expect(await page.evaluate(() => window.sharedEditorHarness.text())).toContain("Paper**pasted**");
        expect(await page.evaluate(() => window.sharedEditorHarness.errors())).toEqual([]);
        if (outcome === "typing") expect(await page.evaluate(() => window.sharedEditorHarness.text())).toContain("Paper**pasted**later");
      } else {
        await page.waitForFunction(() => window.sharedEditorHarness.errors().includes("recovery:pasted"));
        expect(await page.evaluate(() => window.sharedEditorHarness.text())).not.toContain("pasted");
        if (outcome === "disposed") expect(await page.evaluate(() => window.sharedEditorHarness.text())).toBe("Replacement");
      }
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  });
}

test("focus preloads the HTML sanitizer before plain paste", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(new URL(request.url()).pathname));
  try {
    await page.goto(server.url.href);
    await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
    await page.keyboard.press("End");
    await paste(page, "");
    expect(await page.evaluate(() => window.sharedEditorHarness.text())).toContain("Paperpasted");
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2b-ste-cell"));
    expect(requests).toContain(sanitizerPath);
  } finally {
    await context.close();
  }
});

test("public tableGrid composition lazily loads its HTML paste parser", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = pageErrors(page);
  try {
    await page.goto(new URL("grid", server.url).href);
    await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
    await page.keyboard.press("End");
    await paste(page);
    await page.waitForFunction(() => window.clipboardGrid.text().includes("pasted") || window.clipboardGrid.errors().length > 0);
    expect(await page.evaluate(() => window.clipboardGrid.errors())).toEqual([]);
    expect(await page.evaluate(() => window.clipboardGrid.text())).toContain("Paper**pasted**");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
