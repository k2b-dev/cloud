import { afterAll, beforeAll, expect, test } from "bun:test";
import { basename } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../test/browser";
import type {} from "../../test/clipboard-grid.fixture";
import type {} from "../../test/text-editor-browser-harness";
import { CELLS } from "./table-lines";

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
    conditions: ["browser"],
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
      await page.keyboard.press("F2");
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
    await page.keyboard.press("F2");
    await paste(page, "");
    expect(await page.evaluate(() => window.sharedEditorHarness.text())).toContain("Paperpasted");
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2b-ste-field"));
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
    await page.keyboard.press("F2");
    await paste(page);
    await page.waitForFunction(() => window.clipboardGrid.text().includes("pasted") || window.clipboardGrid.errors().length > 0);
    expect(await page.evaluate(() => window.clipboardGrid.errors())).toEqual([]);
    expect(await page.evaluate(() => window.clipboardGrid.text())).toContain("Paper**pasted**");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

for (const outcome of ["late", "gone"] as const)
  test(`the part for menus and pastes comes ${outcome === "late" ? "late" : "never"}: no letter is lost, and nothing fails in silence`, async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const failures = pageErrors(page);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requests = 0;
    await page.route(`**${sanitizerPath}`, async (route) => {
      requests++;
      await blocked;
      if (outcome === "gone") await route.abort();
      else await route.continue();
    });
    const text = () => page.evaluate(() => window.sharedEditorHarness.text());
    const reported = () => page.evaluate(() => window.sharedEditorHarness.errors().filter((error) => !error.startsWith("images:")));
    const picture = () =>
      page.evaluate(() => {
        let seen = 0;
        const outside = (event: ClipboardEvent) => {
          seen += event.clipboardData!.files.length;
        };
        document.addEventListener("paste", outside);
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
        document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
        document.removeEventListener("paste", outside);
        return seen;
      });
    const plain = (content: string) =>
      page.evaluate((content) => {
        const data = new DataTransfer();
        data.setData("text/plain", content);
        document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
      }, content);
    try {
      await page.goto(server.url.href);
      // A text with a table asks for it at once, before anybody clicks.
      await page.waitForSelector(".k2b-ste-cell");
      // Every key works without it, also the one that adds a row, and a line of plain text.
      await page.locator('.k2b-ste-cell[data-r="2"][data-c="0"]').click();
      await page.keyboard.type("Pens");
      await page.keyboard.press("Tab");
      await page.keyboard.type("7");
      await page.keyboard.press("Tab");
      await page.keyboard.type("Dye");
      await page.keyboard.press("Tab");
      await plain("12");
      const typed = "Before\n\n| Product | Count |\n| :--- | ---: |\n| Paper | 4 |\n| Pens | 7 |\n| Dye  | 12  |\n\nAfter";
      expect(await text()).toBe(typed);
      // A picture does not wait for it, and the page around the editor sees the paste as well.
      expect(await picture()).toBe(1);
      expect(await page.evaluate(() => window.sharedEditorHarness.errors())).toEqual(["images:1"]);
      expect(await text()).toBe(typed);
      expect(requests).toBe(1);
      await page.keyboard.press("Alt+ArrowUp");
      expect(await text()).toBe(typed);
      // Somebody else adds a row above meanwhile. The action still means the row in which it began.
      await page.evaluate(() => window.sharedEditorHarness.remoteStructure("insertRow", 1));
      const waiting = await text();
      expect(waiting).not.toBe(typed);
      release();
      if (outcome === "late") {
        await page.waitForFunction((waiting) => window.sharedEditorHarness.text() !== waiting, waiting);
        expect(await text()).toBe(waiting.replace("| Pens | 7 |\n| Dye  | 12  |", "| Dye  | 12  |\n| Pens | 7 |"));
        // The focus is in the cell in which it began, one row further up.
        expect(
          await page.evaluate(() => {
            const field = document.activeElement!;
            const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")!.dataset;
            return field.matches(".k2b-ste-field") && [activeR, activeC];
          }),
        ).toEqual(["3", "1"]);
        // The row took the choice along.
        await plain("a\tb");
        expect(await text()).toMatch(/\| Dye +\| a +\| b +\|/);
        expect(await reported()).toEqual([]);
      } else {
        await page.waitForFunction(() => window.sharedEditorHarness.errors().includes("notLoaded:moveRowUp"));
        expect(await reported()).toEqual(["notLoaded:moveRowUp"]);
        // The person gets a paste that needs it back as text.
        await plain("a\tb");
        await page.waitForFunction(() => window.sharedEditorHarness.errors().includes("recovery:a\tb"));
        expect(await reported()).toEqual(["notLoaded:moveRowUp", "recovery:a\tb"]);
        expect(await text()).toBe(waiting);
        // In the text it goes in as it is.
        await page.locator(".cm-line", { hasText: "After" }).click();
        await page.keyboard.press("End");
        await plain(" a | b");
        await page.waitForFunction(() => window.sharedEditorHarness.text().endsWith("After a | b"));
        expect((await reported()).length).toBe(2);
      }
      await page.keyboard.type("on");
      expect(await text()).toContain("on");
      expect(failures).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  });

/** The editor before its later part is there. `arrives` lets it come, or fail. */
const early = async (outcome: "late" | "never" = "late") => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const failures = pageErrors(page);
  const { promise: blocked, resolve: release } = Promise.withResolvers<void>();
  let gone = outcome !== "late";
  await page.route(`**${sanitizerPath}`, async (route) => {
    await blocked;
    if (gone) await route.abort();
    else await route.continue();
  });
  await page.goto(server.url.href);
  await page.waitForSelector(".k2b-ste-cell");
  return {
    page,
    cell: (r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`),
    text: () => page.evaluate(() => window.sharedEditorHarness.text()),
    errors: () => page.evaluate(() => window.sharedEditorHarness.errors()),
    paste: (data: Record<string, string>) =>
      page.evaluate((data) => {
        const clipboard = new DataTransfer();
        for (const [type, value] of Object.entries(data)) clipboard.setData(type, value);
        document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
      }, data),
    arrives: release,
    /** The next request gets an answer. */
    online: () => {
      gone = false;
    },
    async [Symbol.asyncDispose]() {
      release();
      await context.close();
      expect(failures).toEqual([]);
    },
  };
};

test("a paste into a table that waits never takes the letters along that were typed meanwhile", async () => {
  const several = {
    "tab-separated text": { "text/plain": "P\tR" },
    "copied cells": { "text/plain": "P\tR", [CELLS]: JSON.stringify([["P", "R"]]) },
    "a table of a web page": { "text/plain": "P\tR", "text/html": "<table><tr><td>P</td><td>R</td></tr></table>" },
  };
  const one = { "text/plain": "P", "text/html": "<b>P</b>" };
  for (const [name, data] of Object.entries({ ...several, "one word": one }))
    for (const opened of [false, true]) {
      await using editor = await early();
      const { page } = editor;
      await editor.cell(1, 0).click();
      if (opened) await page.keyboard.press("F2");
      await editor.paste(data);
      await page.keyboard.type("x");
      const typed = await editor.text();
      expect(typed).toContain(opened ? "| Paperx | 4 |" : "| x | 4 |");
      editor.arrives();
      // Formatted text goes into the text of an open cell, where it was meant to go.
      const both = opened && data === one;
      await page.waitForFunction(
        (typed) => window.sharedEditorHarness.text() !== typed || window.sharedEditorHarness.errors().length > 0,
        typed,
      );
      expect({ name, opened, text: await editor.text(), errors: await editor.errors() }).toEqual({
        name,
        opened,
        text: both ? typed.replace("Paperx", "Paper**P**x") : typed,
        errors: both ? [] : [`recovery:${data["text/plain"]}`],
      });
      await page.keyboard.type("y");
      if (!both) expect(await editor.text()).toContain(opened ? "| Paperxy | 4 |" : "| xy | 4 |");
    }
}, 60_000);

test("a format that waits goes around the letters typed since, and never beside them", async () => {
  for (const [name, keys, expected] of [
    ["chosen", [], "| **newer** | 4 |"],
    ["opened", ["F2"], "| Paper**newer** | 4 |"],
    ["in the middle", ["F2", "ArrowLeft", "ArrowLeft"], "| Pap**newer**er | 4 |"],
    ["over a selection", ["F2", "Shift+ArrowLeft", "Shift+ArrowLeft"], "| Pap**newer** | 4 |"],
  ] as const) {
    await using editor = await early();
    const { page } = editor;
    await editor.cell(1, 0).click();
    for (const key of keys) await page.keyboard.press(key);
    await page.keyboard.press("Control+b");
    await page.keyboard.type("new");
    editor.arrives();
    await page.waitForFunction(() => window.sharedEditorHarness.text().includes("**"));
    // The person goes on in the middle of the word.
    await page.keyboard.type("er");
    const row = (await editor.text()).split("\n").find((line) => line.includes("**"));
    expect({ name, row, errors: await editor.errors() }).toEqual({ name, row: expected, errors: [] });
  }
  // Nothing typed: the whole cell, as without the wait.
  await using editor = await early();
  await editor.cell(1, 0).click();
  await editor.page.keyboard.press("Control+b");
  editor.arrives();
  await editor.page.waitForFunction(() => window.sharedEditorHarness.text().includes("| **Paper** | 4 |"));
  expect(await editor.errors()).toEqual([]);
}, 60_000);

test("a move of the row that waits does not end the word that is typed meanwhile", async () => {
  for (const opened of [false, true]) {
    await using editor = await early();
    const { page } = editor;
    await editor.cell(1, 0).click();
    if (opened) await page.keyboard.press("F2");
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.type("ab");
    editor.arrives();
    await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 0);
    await page.keyboard.type("c");
    expect(await editor.errors()).toEqual(["structureFailed"]);
    expect(await editor.text()).toContain(opened ? "| Paperabc | 4 |" : "| abc | 4 |");
  }
}, 60_000);

/** The same steps before and after the later part is there; `[` and `]` stand around the selection. */
const write = async (page: Page, marked: string) => {
  const from = marked.indexOf("[");
  const text = marked.replaceAll(/[[\]]/g, "");
  await page.evaluate(
    ([text, from, to]) => {
      window.sharedEditorHarness.load(text);
      window.sharedEditorHarness.selection(from, to);
    },
    [text, from, marked.indexOf("]") - 1] as const,
  );
};
type Command = Parameters<Window["sharedEditorHarness"]["command"]>[0];
const command = (page: Page, name: Command) => page.evaluate((name) => window.sharedEditorHarness.command(name), name);

test("a command of the text that comes before its part does the same as one that comes after it", async () => {
  await using ready = await early();
  ready.arrives();
  const steps: [text: string, commands: Command[]][] = [
    ["One [two] three", ["bold"]],
    ["One [two] three", ["bold", "italic"]],
    ["One **[two]** three", ["bold"]],
    ["One [two] three", ["link"]],
    ["[One\ntwo]\n\nthree", ["bulletList"]],
    ["[One\ntwo]\n\nthree", ["orderedList", "quote"]],
    ["One[]\n\nthree", ["heading1"]],
    ["One[]\n\nthree", ["heading3", "heading2"]],
    ["[One\ntwo]", ["codeBlock"]],
    ["One[]", ["rule"]],
    ["One[]", ["table"]],
  ];
  const held: { marked: string; names: Command[]; text: string }[] = [];
  for (const [marked, names] of steps) {
    await write(ready.page, marked);
    await ready.page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"));
    for (const name of names) await command(ready.page, name);
    await ready.page.keyboard.type("x");
    held.push({ marked, names, text: await ready.text() });
  }
  for (const { marked, names, text } of held) {
    await using editor = await early();
    await write(editor.page, marked);
    for (const name of names) await command(editor.page, name);
    expect(await editor.text()).toBe(marked.replaceAll(/[[\]]/g, ""));
    editor.arrives();
    await editor.page.waitForFunction((before) => window.sharedEditorHarness.text() !== before, await editor.text());
    await editor.page.waitForTimeout(0);
    await editor.page.keyboard.type("x");
    expect({ marked, names, text: await editor.text(), errors: await editor.errors() }).toEqual({ marked, names, text, errors: [] });
  }
}, 120_000);

test("a command of the text that waits takes the letters typed since, and leaves who has gone on where they are", async () => {
  const typed = async (marked: string, name: Command, text: string, expected: string, undone: string) => {
    await using editor = await early();
    const { page } = editor;
    await write(page, marked);
    await command(page, name);
    await page.keyboard.type(text);
    const before = await editor.text();
    editor.arrives();
    await page.waitForFunction((before) => window.sharedEditorHarness.text() !== before, before);
    await page.keyboard.type("er");
    expect({ name, text: await editor.text(), errors: await editor.errors() }).toEqual({ name, text: expected, errors: [] });
    for (let step = 0; step < 2; step++) await page.keyboard.press("ControlOrMeta+z");
    expect({ name, undone: await editor.text() }).toEqual({ name, undone });
  };
  await typed("One [] three", "bold", "new", "One **newer** three", "One new three");
  await typed("One [two] three", "italic", "new", "One *newer* three", "One new three");
  await typed("One[]", "heading1", " new", "# One newer", "One new");
  await typed("One[]", "bulletList", " new", "- One newer", "One new");

  // Who writes elsewhere stays there, and so does the command.
  await using editor = await early();
  const { page } = editor;
  await write(page, "One [two]\n\nLast");
  await command(page, "bold");
  await page.evaluate(() => {
    window.sharedEditorHarness.remote(0, "From somebody else. ");
    window.sharedEditorHarness.selection(window.sharedEditorHarness.text().length);
  });
  await page.keyboard.type(" wo");
  editor.arrives();
  await page.waitForFunction(() => window.sharedEditorHarness.text().includes("**"));
  await page.keyboard.type("rd");
  expect(await editor.text()).toBe("From somebody else. One **two**\n\nLast word");
  expect(await editor.errors()).toEqual([]);
}, 60_000);

test("a command of the text that has lost its place says so and changes nothing", async () => {
  for (const [marked, change] of [
    ["One [] three", () => window.sharedEditorHarness.selection(0)],
    ["One [two] three", () => window.sharedEditorHarness.remote(3, "", 8)],
    ["One [two] three", () => window.sharedEditorHarness.readOnly(true)],
  ] as const) {
    await using editor = await early();
    const { page } = editor;
    await write(page, marked);
    await command(page, "bold");
    await page.evaluate(change);
    const before = await editor.text();
    editor.arrives();
    await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 0);
    expect({ marked, text: await editor.text(), errors: await editor.errors() }).toEqual({
      marked,
      text: before,
      errors: ["notApplied:bold"],
    });
  }
}, 60_000);

test("without its part a command of the text says what did not work, writing goes on, and the next try works", async () => {
  await using editor = await early("never");
  const { page } = editor;
  await write(page, "One [two] three");
  await command(page, "bold");
  editor.arrives();
  await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 0);
  expect(await editor.errors()).toEqual(["notLoaded:bold"]);
  await page.keyboard.type("new");
  await page.keyboard.press("Enter");
  expect(await editor.text()).toBe("One new\nthree");
  // Every try asks again, and says it again.
  await command(page, "heading1");
  await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 1);
  expect(await editor.errors()).toEqual(["notLoaded:bold", "notLoaded:heading1"]);
  editor.online();
  await command(page, "heading1");
  await page.waitForFunction(() => window.sharedEditorHarness.text().includes("# "));
  expect(await editor.text()).toBe("One new\n# three");
  expect((await editor.errors()).length).toBe(2);
}, 60_000);

for (const outcome of ["late", "never"] as const)
  test(`another person moves or deletes the row or the column before the later part is there, and it comes ${outcome}: everything typed is in the cell or comes back`, async () => {
    for (const change of [
      ["moveRow", 1, 2],
      ["moveColumn", 0, 1],
      ["deleteRow", 1, 0],
      ["deleteColumn", 0, 0],
      ["deleteTable", 0, 0],
    ] as const) {
      await using editor = await early(outcome);
      const { page } = editor;
      await editor.cell(1, 0).click();
      await page.keyboard.type("abc");
      await page.evaluate(([change, at, to]) => window.sharedEditorHarness.remoteStructure(change, at, to), change);
      const left = await editor.text();
      await page.keyboard.type("de");
      editor.arrives();
      await page.keyboard.type("f");
      await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 1);
      expect({ change, errors: await editor.errors(), text: await editor.text() }).toEqual({
        change,
        errors: ["cellRemoved", "recovery:abcdef"],
        text: left,
      });
    }
  }, 60_000);

for (const place of ["the text", "a cell"] as const)
  for (const kind of ["plain", "html"] as const)
    for (const outcome of [
      "arrives",
      "fails",
      "comes after the person moved on",
      "comes after the editor closed",
      "waits already",
    ] as const)
      test(`a picture pasted with ${kind} text into ${place}, and the part ${outcome}: the page and the host get it once`, async () => {
        const context = await browser.newContext();
        const page = await context.newPage();
        const failures = pageErrors(page);
        let release!: () => void;
        const blocked = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(`**${sanitizerPath}`, async (route) => {
          await blocked;
          if (outcome === "fails") await route.abort();
          else await route.continue();
        });
        const content = kind === "html" ? "pasted" : " a | b";
        const pasteWithPicture = () =>
          page.evaluate(
            ({ content, html }) => {
              const data = new DataTransfer();
              data.setData("text/plain", content);
              if (html) data.setData("text/html", "<b>pasted</b>");
              data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
              document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
            },
            { content, html: kind === "html" },
          );
        const seen = () =>
          page.evaluate(() => ({
            page: Reflect.get(window, "pastedFiles") as string[],
            host: window.sharedEditorHarness.errors(),
            text: window.sharedEditorHarness.text(),
          }));
        try {
          await page.goto(server.url.href);
          await page.waitForSelector(".k2b-ste-cell");
          await page.evaluate(() => {
            const files: string[] = [];
            Reflect.set(window, "pastedFiles", files);
            // As a page does that uploads what is pasted anywhere on it.
            document.getElementById("root")!.addEventListener("paste", (event) => {
              files.push(...[...event.clipboardData!.files].map((file) => file.name));
            });
          });
          if (place === "a cell") {
            await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
            await page.keyboard.press("F2");
          } else {
            await page.locator(".cm-line", { hasText: "After" }).click();
            await page.keyboard.press("End");
          }
          const before = (await seen()).text;
          if (outcome === "waits already") await paste(page, "<i>first</i>");
          await pasteWithPicture();
          if (outcome === "comes after the person moved on")
            await page.evaluate(() => {
              const button = document.createElement("button");
              document.body.append(button);
              button.focus();
            });
          if (outcome === "comes after the editor closed") await page.evaluate(() => window.sharedEditorHarness.load("Replacement"));
          release();
          const goesIn = outcome === "arrives" || (outcome === "fails" && place === "the text" && kind === "plain");
          if (goesIn) {
            await page.waitForFunction((before) => window.sharedEditorHarness.text() !== before, before);
            const [found, put] =
              place === "a cell"
                ? ["Paper", kind === "html" ? "**pasted**" : " a \\| b"]
                : ["After", kind === "html" ? "**pasted**" : " a | b"];
            const { text, ...files } = await seen();
            expect(text).toContain(found + put);
            expect(files).toEqual({ page: ["shot.png"], host: ["images:1"] });
          } else {
            const recovery = `recovery:${content}`;
            await page.waitForFunction((recovery) => window.sharedEditorHarness.errors().includes(recovery), recovery);
            if (outcome === "waits already") await page.waitForFunction((before) => window.sharedEditorHarness.text() !== before, before);
            const { text, ...files } = await seen();
            expect(text).not.toContain(content.trim());
            expect(files).toEqual({ page: ["shot.png"], host: ["images:1", recovery] });
          }
          expect(failures).toEqual([]);
        } finally {
          release();
          await context.close();
        }
      });
