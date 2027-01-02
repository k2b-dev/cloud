import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { basename } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, pageErrors } from "../../test/browser";
import type {} from "../../test/text-editor-browser-harness";
import type {} from "../../test/text-editor-component-harness";

// The editor loads a part of its code after the page. Whatever a person does to the text they are writing must come to the
// same text, whenever that part arrives: each way of writing below runs with the part there from the start, with the part
// arriving between two letters, and with the part arriving after the last key.

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let latePart: string;
beforeAll(async () => {
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  const scripts = new Map<string, string>();
  const entries = new Map<string, string>();
  const build = await Bun.build({
    entrypoints: [
      new URL("../../test/text-editor-browser-harness.ts", import.meta.url).pathname,
      new URL("../../test/text-editor-component-harness.ts", import.meta.url).pathname,
    ],
    target: "browser",
    conditions: ["browser", "production"],
    format: "esm",
    splitting: true,
    plugins: [
      {
        name: "text-editor-late-part-source",
        setup(builder) {
          builder.onResolve({ filter: /^@k2b\/ui$/ }, () => ({ path: new URL("../index.ts", import.meta.url).pathname }));
          builder.onResolve({ filter: /^@k2b\/ui\/text-editor$/ }, () => ({
            path: new URL("../text-editor.ts", import.meta.url).pathname,
          }));
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            if (!result?.code) throw new Error(`Could not compile ${path}`);
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Editor harnesses failed to build");
  for (const output of build.outputs) {
    const path = `/${basename(output.path)}`;
    const source = await output.text();
    scripts.set(path, source);
    if (output.kind === "entry-point") entries.set(path.includes("component") ? "/component" : "/", path);
    else if (source.includes("function createDOMPurify")) latePart = path;
  }
  expect(latePart).toBeDefined();
  const css = await Bun.file(new URL("../styles/text-editor.css", import.meta.url)).text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      const script = scripts.get(path);
      if (script !== undefined) return new Response(script, { headers: { "content-type": "application/javascript" } });
      if (path === "/text-editor.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (/^\/assets\/(?:fonts\/)?[\w.-]+$/.test(path))
        return new Response(Bun.file(new URL(`../../dist/${path.slice(8)}`, import.meta.url)));
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/global.css"><link rel="stylesheet" href="/text-editor.css"></head><body class="k2b-ui"><div id="root"></div><script type="module" src="${entries.get(path)}"></script></body></html>`,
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

const moments = ["before the first key", "between two letters", "after the last key"] as const;
type Moment = (typeof moments)[number];
type Way = { page: Page; between: () => Promise<void> };

const text = (page: Page) =>
  page.evaluate(() => window.sharedEditorHarness?.text() ?? window.sharedComponentHarness.view.state.doc.toString());

const write = async (
  moment: Moment,
  way: (way: Way) => Promise<void>,
  expected: string,
  { path = "/", options = {} }: { path?: string; options?: BrowserContextOptions } = {},
) => {
  const context = await browser.newContext(options);
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    const released = Promise.withResolvers<void>();
    let here = false;
    await page.route(`**${latePart}`, async (route) => {
      await released.promise;
      await route.continue();
    });
    const arrive = async () => {
      released.resolve();
      // The same module as the editor asks for: this ends when it has run.
      await page.evaluate(`import(${JSON.stringify(latePart)}).then(() => {})`);
      here = true;
    };
    await page.goto(new URL(path, server.url).href);
    await page.locator(".cm-content").waitFor();
    await page.locator(".cm-content").focus();
    if (moment === "before the first key") await arrive();
    await way({
      page,
      between: async () => {
        if (moment === "between two letters") await arrive();
      },
    });
    if (moment === "after the last key") await arrive();
    expect(here).toBe(true);
    // A paste that waited goes in a moment after the part has run.
    await page
      .waitForFunction(
        (expected) => (window.sharedEditorHarness?.text() ?? window.sharedComponentHarness.view.state.doc.toString()) === expected,
        expected,
        { timeout: 5_000 },
      )
      .catch(() => {});
    expect(await text(page)).toBe(expected);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** Puts a text in the editor and selects a part of it. */
const start = (page: Page, doc: string, selected = "") =>
  page.evaluate(
    ([doc, selected]) => {
      window.sharedEditorHarness.load(doc);
      const from = doc.indexOf(selected);
      window.sharedEditorHarness.selection(from, from + selected.length);
    },
    [doc, selected] as const,
  );
type Command = Parameters<Window["sharedEditorHarness"]["command"]>[0];
const command = (page: Page, name: Command) => page.evaluate((name) => void window.sharedEditorHarness.command(name), name);

const ways: [name: string, way: (way: Way) => Promise<void>, text: string][] = [
  [
    "a heading, and Enter after it",
    async ({ page, between }) => {
      await start(page, "");
      await command(page, "heading1");
      await page.keyboard.type("Ti");
      await between();
      await page.keyboard.type("tle");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Body text");
    },
    "# Title\nBody text",
  ],
  [
    "a list, and Enter after it",
    async ({ page, between }) => {
      await start(page, "");
      await command(page, "bulletList");
      await page.keyboard.type("one");
      await page.keyboard.press("Enter");
      await between();
      await page.keyboard.type("two");
    },
    "- one\ntwo",
  ],
  [
    "a quote, and Enter after it",
    async ({ page, between }) => {
      await start(page, "");
      await command(page, "quote");
      await page.keyboard.type("said");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await between();
      await page.keyboard.type("next");
    },
    "> said\n\nnext",
  ],
  [
    "a link, and its address",
    async ({ page, between }) => {
      await start(page, "See the plan today", "the plan");
      await command(page, "link");
      await page.keyboard.type("https://exa");
      await between();
      await page.keyboard.type("mple.org/a");
    },
    "See [the plan](https://example.org/a) today",
  ],
  [
    "a table, and its first title",
    async ({ page, between }) => {
      await start(page, "Intro");
      await command(page, "table");
      await page.keyboard.type("Na");
      await between();
      await page.keyboard.type("me");
    },
    "Intro\n\n| Name | Column 2 |\n| --- | --- |\n|   |   |\n",
  ],
  [
    "bold, and then everything deleted",
    async ({ page, between }) => {
      await start(page, "old text", "old text");
      await command(page, "bold");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("n");
      await between();
      await page.keyboard.type("ew");
    },
    "new",
  ],
  [
    "bold, and then a paste",
    async ({ page, between }) => {
      await start(page, "");
      await command(page, "bold");
      await page.evaluate(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "P");
        clipboardData.setData("text/html", "<i>P</i>");
        document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
      });
      await between();
    },
    "***P***",
  ],
  [
    "bold by key, and Undo right after it",
    async ({ page, between }) => {
      await start(page, "");
      await page.keyboard.type("One two");
      for (const _ of "two") await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("ControlOrMeta+b");
      await page.keyboard.press("ControlOrMeta+z");
      await between();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.type("!");
    },
    "One two!",
  ],
  [
    "a composed word in bold",
    async ({ page, between }) => {
      await start(page, "One two three", "two");
      await command(page, "bold");
      if (browserName === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.imeSetComposition", { text: "ne", selectionStart: 2, selectionEnd: 2 });
        await between();
        await cdp.send("Input.imeSetComposition", { text: "newe", selectionStart: 4, selectionEnd: 4 });
        await cdp.send("Input.insertText", { text: "newer" });
      } else {
        // Playwright has no input method for WebKit: the same events, with the letters that the browser writes.
        const step = (type: string, data: string) =>
          page.evaluate(
            ([type, data]) => {
              const field = document.activeElement!;
              if (type === "compositionstart") field.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
              document.execCommand("insertText", false, data);
              if (type === "compositionend") field.dispatchEvent(new CompositionEvent(type, { bubbles: true, data: "newer" }));
            },
            [type, data] as const,
          );
        await step("compositionstart", "ne");
        await between();
        await step("compositionupdate", "we");
        await step("compositionend", "r");
      }
      await page.keyboard.type("!");
    },
    "One **newer!** three",
  ],
];

for (const [name, way, expected] of ways)
  describe(name, () => {
    for (const moment of moments) test(`the later part comes ${moment}`, () => write(moment, way, expected), 30_000);
  });

for (const width of [1440, 390])
  describe(`formats from the menus of the toolbar at ${width} px`, () => {
    for (const moment of moments)
      test(
        `the later part comes ${moment}`,
        () =>
          write(
            moment,
            async ({ page, between }) => {
              const choose = async (menu: string, entry: string) => {
                await page.getByRole("button", { name: menu, exact: true }).click();
                await page.getByRole("menuitem", { name: entry }).click();
                await page.waitForFunction(() => document.activeElement?.matches(".cm-content"));
              };
              await choose("Überschrift", "Überschrift 1");
              await page.keyboard.type("Ang");
              await between();
              await page.keyboard.type("ebot ");
              await choose("Code", "Inline-Code");
              await page.keyboard.type("A1");
            },
            "# Angebot `A1`",
            {
              path: "/component?state=empty",
              options:
                width === 390 ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width, height: 900 } },
            },
          ),
        30_000,
      );
  });
