import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, type BrowserContextOptions, devices } from "playwright";
import { browserName, hoverInPlace, launchBrowser, missedByFinger, offLook, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/text-editor-component-harness";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const { transformAsync } = await import("@babel/core");
  const typescript = (await import("@babel/preset-typescript")).default;
  const solid = (await import("babel-preset-solid")).default;
  const build = await Bun.build({
    entrypoints: [new URL("../../test/text-editor-component-harness.ts", import.meta.url).pathname],
    target: "browser",
    conditions: ["browser", "production"],
    format: "iife",
    plugins: [
      {
        name: "text-editor-component-source",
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
  if (!build.success) throw new AggregateError(build.logs, "Component fixture failed to build");
  const script = await build.outputs[0]!.text();
  const editorCss = await Bun.file(new URL("../styles/text-editor.css", import.meta.url)).text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/fixture.js") return new Response(script, { headers: { "content-type": "application/javascript" } });
      if (path === "/text-editor.css") return new Response(editorCss, { headers: { "content-type": "text/css" } });
      if (/^\/assets\/(?:fonts\/)?[\w.-]+$/.test(path))
        return new Response(Bun.file(new URL(`../../dist/${path.slice(8)}`, import.meta.url)));
      return new Response(
        '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/global.css"><link rel="stylesheet" href="/text-editor.css"><style>body{margin:0}main{max-width:760px;margin:20px auto;padding:16px}#outside{margin-bottom:120px}</style></head><body class="k2b-ui"><main><div id="root"></div><button id="outside">Outside</button></main><script src="/fixture.js"></script></body></html>',
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 30000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});
const { defaultBrowserType: _, ...phone } = devices[browserName === "webkit" ? "iPhone 15" : "Pixel 7"];
const profiles: Record<string, BrowserContextOptions> = { desktop: { viewport: { width: 1440, height: 900 } }, phone };

// on a narrow screen the menu is a sheet, whose entries are buttons with a fill of their own
for (const [place, options] of [
  ["the sheet at 390 px with touch", { ...phone, viewport: { width: 390, height: 844 } }],
  ["the menu at 1440 px with a mouse", profiles.desktop!],
] as const)
  test(`the alignment of a column has the quiet look of a segmented control in ${place}`, async () => {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      await page.goto(server.url.href);
      await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
      await page.keyboard.press("Shift+F10");
      const choices = page.getByRole("menuitemradio").filter({ visible: true });
      await choices.nth(2).waitFor();
      expect(await page.locator(".k2b-gesture-menu__sheet-menu").filter({ visible: true }).count()).toBe(options.hasTouch ? 1 : 0);
      await settled(page);
      if (process.env.TEXT_EDITOR_SHOTS)
        await page.screenshot({ path: `${process.env.TEXT_EDITOR_SHOTS}/table-${page.viewportSize()!.width}.png` });
      expect(await choices.count()).toBe(3);
      expect(await offLook(choices)).toEqual([]);
      if (options.hasTouch) expect(await missedByFinger(choices)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

for (const [name, options] of Object.entries(profiles))
  describe(name, () => {
    test("phone toolbar clearance belongs only to an editor with its own toolbar", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        for (const ownToolbar of [true, false]) {
          await page.goto(`${server.url.href}?state=empty${ownToolbar ? "" : "&toolbar=host"}`);
          const editor = page.locator(".cm-content");
          await editor.waitFor();
          const host = page.locator(".k2b-ste-host");
          const before = await host.boundingBox();
          await editor.click();
          await page.locator('.k2b-text-editor[data-active="true"]').waitFor();
          expect(await host.evaluate((element) => getComputedStyle(element).paddingBottom)).toBe(
            ownToolbar && name === "phone" ? "96px" : "0px",
          );
          if (!ownToolbar) expect(await host.boundingBox()).toEqual(before);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

    test("toolbar formats the cell selection without a view switch; a source view returns to formatted", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.goto(server.url.href);
        const cell = page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]');
        await cell.waitFor();
        await settled(page);
        const tableWidth = await cell.evaluate((element) => {
          const wrapper = element.closest(".k2b-ste-table")!;
          // The grip gutter is the wrapper's left padding.
          const gutter = Number.parseFloat(getComputedStyle(wrapper).paddingLeft);
          return { available: wrapper.clientWidth - gutter, table: wrapper.querySelector("table")!.getBoundingClientRect().width };
        });
        expect(tableWidth.table).toBeGreaterThanOrEqual(tableWidth.available - (name === "desktop" ? 32 : 0));
        // On a chosen cell the bar formats everything in it.
        await cell.click();
        await page.getByRole("button", { name: "Fett", exact: true }).click();
        expect(await page.evaluate(() => window.sharedComponentHarness.view.state.doc.toString())).toContain("**Visitenkarten**");
        // Editing is always formatted: the toolbar offers no Formatted/Markdown switch.
        expect(await page.locator(".k2b-ste-views").count()).toBe(0);
        expect(await page.getByRole("radio", { name: "Markdown", exact: true }).count()).toBe(0);
        // A source view (the table check's "Check Markdown") keeps its tools and the way back.
        await page.goto(server.url.href + "?state=source");
        await page.locator(".k2b-ste-views").waitFor();
        expect(await page.locator(".k2b-ste-table").count()).toBe(0);
        // Phones show the toolbar for the focused editor.
        await page.locator(".cm-content").click();
        await page.getByRole("button", { name: "Tabelle", exact: true }).click();
        expect(await page.evaluate(() => window.sharedComponentHarness.view.state.doc.toString())).toContain("Spalte 1");
        await page.getByRole("radio", { name: "Markdown", exact: true }).focus();
        await page.keyboard.press("ArrowLeft");
        await page.locator(".k2b-ste-table").first().waitFor();
        expect(await page.locator(".k2b-ste-views").count()).toBe(0);
        // The switch is gone; keyboard focus continues in the text instead of falling back to the page.
        await page.waitForFunction(() => document.activeElement?.closest(".k2b-text-editor") !== null);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test("dictation stands in for the formatting row at its height and writes at the caret", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.goto(server.url.href + "?state=dictation");
        const microphone = page.getByRole("button", { name: "Diktieren", exact: true });
        await microphone.waitFor();
        await page.evaluate(() => {
          const view = window.sharedComponentHarness.view;
          view.dispatch({ selection: { anchor: view.state.doc.length } });
        });
        await settled(page);
        // A person dictates while editing: the toolbar is in its active place, on a phone above the keyboard. The
        // focused view keeps restarting its caret blink, so the rest waits for frames instead of `settled`.
        await page.evaluate(() => window.sharedComponentHarness.view.focus());
        const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await frames();
        const row = (await page.locator(".k2b-ste-toolbar").boundingBox())!;
        // The microphone stays visible at the end of the row, also where the row scrolls on a phone.
        const mic = (await microphone.boundingBox())!;
        expect(mic.x + mic.width).toBeLessThanOrEqual(row.x + row.width + 1);
        await microphone.click();
        await page.evaluate(() => {
          const emit = (window as unknown as { dictationEmit: (event: unknown) => void }).dictationEmit;
          emit({ type: "state", state: "live", maxMs: 600_000 });
          emit({ type: "text", text: "Bis bald" });
        });
        await page.getByRole("group", { name: "Diktat läuft" }).waitFor();
        await page.waitForFunction(() => window.sharedComponentHarness.view.state.doc.toString().endsWith("Lena Bis bald"));
        await frames();
        expect((await page.locator(".k2b-ste-toolbar").boundingBox())!.height).toBe(row.height);
        await page.getByRole("button", { name: "Diktat verwerfen" }).click();
        await page.waitForFunction(() => window.sharedComponentHarness.view.state.doc.toString().endsWith("Lena"));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test("rejected input remains copyable through notice dismissal", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        await page.goto(server.url.href + "?state=error");
        await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
        await page.keyboard.press("F2");
        await page.keyboard.type("!");
        const recovery = page.locator(".k2b-ste-recovery");
        expect(await recovery.inputValue()).toBe("Visitenkarten!");
        expect(await page.locator(".k2b-ste-field").first().getAttribute("contenteditable")).toBe("false");
        await page.getByRole("button", { name: "Schließen", exact: true }).click();
        expect(await recovery.inputValue()).toBe("Visitenkarten!");
        await page.getByRole("button", { name: "Gesicherte Eingabe verwerfen", exact: true }).click();
        expect(await recovery.count()).toBe(0);
        expect(await page.locator(".k2b-ste-field").first().getAttribute("contenteditable")).toBe("plaintext-only");
      } finally {
        await context.close();
      }
    });
    test("cell context menu opens from the keyboard and alignment applies", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        await page.goto(server.url.href);
        await page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]').click();
        await page.keyboard.press("Shift+F10");
        const center = page.getByRole("menuitemradio", { name: "Mitte" });
        await center.waitFor();
        await settled(page);
        // The field keeps its frame around the cell that the menu acts on.
        const field = page.locator(".k2b-ste-field").first();
        const targetOutline = await field.evaluate((element) => {
          const style = getComputedStyle(element);
          return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
        });
        expect(targetOutline.style).toBe("solid");
        expect(targetOutline.width).toBeGreaterThan(0);
        const alignment = await center.evaluate((button) => {
          const section = button.closest(".k2b-dropdown__section")!;
          const label = section.querySelector(".k2b-dropdown__label")!.getBoundingClientRect();
          const choices = section.querySelector(".k2b-dropdown__row")!.getBoundingClientRect();
          return {
            labelRight: label.right,
            choicesLeft: choices.left,
            labelCenter: label.top + label.height / 2,
            choicesCenter: choices.top + choices.height / 2,
          };
        });
        expect(alignment.labelRight).toBeLessThanOrEqual(alignment.choicesLeft);
        expect(Math.abs(alignment.labelCenter - alignment.choicesCenter)).toBeLessThan(1);
        await center.click();
        expect(await page.evaluate(() => window.sharedComponentHarness.view.state.doc.toString())).toContain("| :---: |");
        await page.keyboard.press("Escape");
        await page.locator("#outside").click();
        expect(await page.locator(".k2b-ste-floating-menu .k2b-dropdown__trigger").count()).toBe(0);
        await page.waitForFunction(() => {
          const field = document.querySelector(".k2b-ste-field");
          return field && getComputedStyle(field).outlineStyle === "none";
        });
      } finally {
        await context.close();
      }
    });
    test("the line above a table opens the menu of the whole table, and a deleted table comes back with its message", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.goto(`${server.url.href}?line`);
        const text = () => page.evaluate(() => window.sharedComponentHarness.view.state.doc.toString());
        const opener = page.locator(".k2b-ste-line-menu");
        await opener.click();
        const menu = page.getByRole("menu").filter({ visible: true });
        await menu.getByRole("menuitem", { name: "Tabelle löschen", exact: true }).waitFor();
        const entries = await menu.locator('[role^="menuitem"]').evaluateAll((items) => items.map((item) => item.textContent!.trim()));
        expect(entries).toEqual([
          "Kopfzeile",
          "Als Markdown bearbeiten",
          ...(name === "phone" ? ["Kopieren", "Markdown"] : ["Tabelle kopieren", "Als Markdown kopieren"]),
          "Tabelle löschen",
        ]);
        // The menu acts on the table without choosing a cell, and the focus goes back to its button.
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.matches(".k2b-ste-line-menu"));
        expect(await page.locator(".k2b-ste-field[data-state]").count()).toBe(0);

        const before = await text();
        const remove = async () => {
          await opener.click();
          await menu.getByRole("menuitem", { name: "Tabelle löschen", exact: true }).click();
          await page.locator(".k2b-ste-notice", { hasText: "Tabelle gelöscht." }).waitFor();
          expect(await text()).not.toContain("|");
        };
        const undo = page.getByRole("button", { name: "Rückgängig", exact: true }).filter({ hasText: "Rückgängig" });
        await remove();
        await undo.click();
        expect(await text()).toBe(before);
        expect(await page.locator(".k2b-ste-notice").count()).toBe(0);
        // Once the person has changed something else, Undo would take that back.
        await remove();
        await page.locator(".cm-line", { hasText: "Lena" }).click();
        await page.keyboard.type("x");
        await page.locator(".k2b-ste-notice").waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test("local table source keeps Markdown rows unwrapped and preserves the space below", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        await page.goto(`${server.url.href}?mockup`);
        const cell = page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]');
        await cell.waitFor();
        await settled(page);
        const following = page.getByText("Viele Grüße", { exact: true });
        const top = await following.evaluate((element) => element.getBoundingClientRect().top + scrollY);
        await cell.click();
        await page.keyboard.press("Shift+F10");
        await page.getByRole("menuitem", { name: "Als Markdown bearbeiten", exact: true }).click();
        const source = page.locator(".k2b-ste-table-source");
        await source.waitFor();
        await settled(page);
        expect(await source.locator(".cm-content").evaluate((element) => getComputedStyle(element).whiteSpace)).toBe("pre");
        expect(await following.evaluate((element) => element.getBoundingClientRect().top + scrollY)).toBe(top);
        if (name === "phone") {
          expect(await source.locator(".k2b-ste-source-body").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
          const heights = await source
            .locator("button:visible")
            .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
          expect(heights.length).toBeGreaterThan(0);
          expect(
            heights.every((height) => height >= 44),
            JSON.stringify(heights),
          ).toBe(true);
        }
        await source.getByRole("button", { name: name === "phone" ? "Fertig" : "Als Tabelle anzeigen", exact: true }).click();
        await source.waitFor({ state: "detached" });
        expect(await cell.isVisible()).toBe(true);
      } finally {
        await context.close();
      }
    });
    test("the add-column control stays at the right edge of a wide table, beyond its last column", async () => {
      const context = await browser.newContext(options);
      try {
        const page = await context.newPage();
        await page.goto(server.url.href);
        await page.waitForFunction(() => !!window.sharedComponentHarness);
        await page.evaluate(() => {
          const columns = Array.from({ length: 10 }, (_, index) => `Long column heading ${index + 1}`);
          const doc = `| ${columns.join(" | ")} |\n| ${columns.map(() => "---").join(" | ")} |\n| ${columns.join(" | ")} |`;
          const view = window.sharedComponentHarness.view;
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } });
        });
        const wrapper = page.locator(".k2b-ste-table");
        await wrapper.waitFor();
        await settled(page);
        expect(await wrapper.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
        const add = wrapper.locator(".k2b-ste-addColumn");
        if (name === "phone") expect(await add.isVisible()).toBe(false);
        else {
          const gaps = await wrapper.evaluate((element) => {
            const box = (part: Element) => part.getBoundingClientRect();
            const add = element.querySelector(".k2b-ste-addColumn")!;
            const edge = box(element).right - box(add).right;
            element.scrollLeft = element.scrollWidth;
            return [edge, box(element).right - box(add).right, box(add).left - box(element.querySelector("table")!).right];
          });
          expect(Math.max(...gaps.map(Math.abs))).toBeLessThan(1);
        }
      } finally {
        await context.close();
      }
    });
    const polish = async () => {
      const context = await browser.newContext(options);
      const page = await context.newPage();
      const errors = pageErrors(page);
      await page.goto(`${server.url.href}?polish`);
      await page.locator(".k2b-ste-cell").first().waitFor();
      await settled(page);
      const cell = (r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
      const openMenu = page.locator(".k2b-ste-table-menu:popover-open");
      const focused = () =>
        page.evaluate(() => {
          const { activeR, activeC } = document.activeElement?.closest<HTMLElement>(".k2b-ste-table")?.dataset ?? {};
          return document.activeElement?.matches(".k2b-ste-field") ? `${activeR},${activeC}` : null;
        });
      return { context, page, errors, cell, openMenu, focused };
    };
    test("no cell or header has a menu button; grips lie on the lines of the grid without moving it", async () => {
      const { context, page, errors, cell } = await polish();
      try {
        const table = page.locator(".k2b-ste-table");
        expect(await table.locator(".k2b-dropdown__trigger, .ti-dots").count()).toBe(0);
        expect(await page.locator(".k2b-ste-floating-menu .k2b-dropdown__trigger").count()).toBe(0);
        expect(
          await table
            .locator("button")
            .evaluateAll(
              (buttons) =>
                buttons.filter((button) => /…|\.\.\./.test(button.textContent + (button.getAttribute("aria-label") ?? ""))).length,
            ),
        ).toBe(0);
        const before = await cell(3, 1).boundingBox();
        if (name === "phone") await cell(3, 1).tap();
        else await hoverInPlace(cell(3, 1));
        await settled(page);
        expect(await cell(3, 1).boundingBox()).toEqual(before);
        const geometry = await page.evaluate(() => {
          const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
          const grid = box(".k2b-ste-table table");
          const row = box('tr[data-r="3"] .k2b-ste-rowMenu');
          const column = box('.k2b-ste-columnMenu[data-c="1"]');
          const pills = [box('tr[data-r="3"] .k2b-ste-rowMenu > i'), box('.k2b-ste-columnMenu[data-c="1"] > i')];
          const [own, head] = [box('.k2b-ste-cell[data-r="3"][data-c="0"]'), box('.k2b-ste-cell[data-r="0"][data-c="1"]')];
          const visible = (selector: string) => getComputedStyle(document.querySelector(selector)!).visibility === "visible";
          return {
            // The middle of a pill is the middle of the line of 1 px, and of its row or its column.
            offLine: [(pills[0]!.left + pills[0]!.right) / 2 - grid.left - 0.5, (pills[1]!.top + pills[1]!.bottom) / 2 - grid.top - 0.5],
            offMiddle: [
              (pills[0]!.top + pills[0]!.bottom - own.top - own.bottom) / 2,
              (pills[1]!.left + pills[1]!.right - head.left - head.right) / 2,
            ],
            covered: row.right - own.left,
            gridLeft: grid.left,
            rowSize: [row.width, row.height],
            columnSize: [column.width, column.height],
            visible: visible('tr[data-r="3"] .k2b-ste-rowMenu') && visible('.k2b-ste-columnMenu[data-c="1"]'),
            paragraph: document.querySelector(".cm-line")!.getBoundingClientRect().left,
          };
        });
        expect(geometry.visible).toBe(true);
        expect(Math.max(...[...geometry.offLine, ...geometry.offMiddle].map(Math.abs))).toBeLessThanOrEqual(1);
        // No grip covers the text of a cell, which begins 10 px inside it.
        expect(geometry.covered).toBeLessThan(10);
        // The left line stands on the edge of the paragraphs, and the grips left of it.
        expect(Math.abs(geometry.gridLeft - geometry.paragraph)).toBeLessThan(0.6);
        if (name === "phone") {
          expect(geometry.rowSize).toEqual([26, 44]);
          expect(geometry.columnSize).toEqual([46, 24]);
          // A taller target than its row: the hidden grip of the next row never takes the tap.
          const hit = await page.evaluate(() => {
            const grip = document.querySelector('tr[data-r="3"] .k2b-ste-rowMenu')!.getBoundingClientRect();
            return document
              .elementFromPoint(grip.left + grip.width / 2, grip.bottom - 2)
              ?.closest("tr")
              ?.getAttribute("data-r");
          });
          expect(hit).toBe("3");
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test("cells of a multi-line row share its height and focus fills the whole cell", async () => {
      const { context, page, errors, cell } = await polish();
      try {
        await cell(1, 1).click();
        await settled(page);
        const rows = await page.locator('tr[data-r="1"]').evaluate((row) => ({
          row: row.getBoundingClientRect().height,
          cells: [...row.querySelectorAll(".k2b-ste-cell")].map((element) => element.getBoundingClientRect().height),
        }));
        expect(rows.cells.length).toBe(5);
        expect(Math.max(...rows.cells) - Math.min(...rows.cells)).toBeLessThan(0.5);
        expect(rows.cells[1]).toBeGreaterThan(50);
        expect(Math.abs(rows.row - rows.cells[1]! - 1)).toBeLessThan(1.5);
        const field = await page.locator(".k2b-ste-field[data-state]").evaluate((element) => ({
          outline: getComputedStyle(element).outlineStyle,
          height: element.getBoundingClientRect().height,
        }));
        expect(field.outline).toBe("solid");
        expect(Math.abs(rows.cells[1]! - field.height)).toBeLessThan(0.5);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test.skipIf(name === "phone")("Shift+F10 and the context-menu key open the cell menu; Escape returns to the cell", async () => {
      const { context, page, errors, cell, openMenu, focused } = await polish();
      try {
        for (const key of ["Shift+F10", "ContextMenu"]) {
          await cell(2, 1).click();
          await page.keyboard.press(key);
          await openMenu.waitFor();
          expect(await openMenu.locator(".k2b-dropdown__label").first().textContent()).toBe("Zeile 2 · Spalte „Wer“");
          expect(await page.evaluate(() => document.activeElement?.closest(".k2b-ste-table-menu") !== null)).toBe(true);
          await openMenu.locator('[role="menuitem"]:focus', { hasText: "Zeile darüber einfügen" }).waitFor();
          // The key opens the menu at the cell, not at a button.
          const menu = await openMenu.boundingBox();
          const anchor = await cell(2, 1).boundingBox();
          expect(Math.abs(menu!.x - anchor!.x)).toBeLessThan(1);
          await page.keyboard.press("ArrowDown");
          await openMenu.locator('[role="menuitem"]:focus', { hasText: "Zeile darunter einfügen" }).waitFor();
          await page.keyboard.press("Escape");
          await openMenu.waitFor({ state: "detached" }).catch(() => {});
          expect(await openMenu.count()).toBe(0);
          expect(await focused()).toBe("2,1");
        }
        expect(await page.locator(".k2b-ste-field").first().getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
        // Moving the row keeps the menu open; Escape returns to the moved cell, not to the old place.
        await cell(1, 0).click();
        await page.keyboard.press("Shift+F10");
        await openMenu.getByRole("menuitem", { name: /^Zeile nach unten/ }).click();
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.matches('[data-active-r="2"][data-active-c="0"] > .k2b-ste-field'));
        expect(await cell(2, 0).textContent()).toBe("Bühne und Technik");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test.skipIf(name === "phone")("the key and the press right after Escape work before the browser announces the close", async () => {
      const { context, page, errors, cell, openMenu, focused } = await polish();
      try {
        const escape = async (then: "key" | "press") =>
          page.evaluate((then) => {
            const menu = document.querySelector<HTMLElement>(".k2b-ste-table-menu:popover-open")!;
            menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            // In the same task, so the toggle event is still on its way.
            if (then === "key") {
              const field = document.querySelector<HTMLElement>(".k2b-ste-field")!;
              field.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
              return;
            }
            const cell = document.querySelector<HTMLElement>('.k2b-ste-cell[data-r="1"][data-c="0"]')!;
            const { x, y } = cell.getBoundingClientRect();
            const at = { bubbles: true, cancelable: true, clientX: x + 4, clientY: y + 4, detail: 1 };
            for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
              cell.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, at));
          }, then);
        await cell(2, 1).click();
        await page.keyboard.press("Shift+F10");
        await openMenu.locator('[role="menuitem"]:focus').waitFor();
        await escape("key");
        await openMenu.locator('[role="menuitem"]:focus').waitFor();
        expect(await openMenu.count()).toBe(1);
        await escape("press");
        await page.waitForFunction(() => document.activeElement?.matches('[data-active-r="1"][data-active-c="0"] > .k2b-ste-field'));
        expect(await openMenu.count()).toBe(0);
        expect(await focused()).toBe("1,0");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test.skipIf(name === "phone")("a grip menu closed before the browser announces it leaves every grip usable", async () => {
      const { context, page, errors, cell, openMenu } = await polish();
      try {
        await cell(1, 0).hover();
        // A busy page can deliver the click and Escape before the menu's toggle event. The browser then sends one
        // toggle from "closed" to "closed", and the grip must still give up its open mark.
        const after = await page.evaluate(async () => {
          const grip = document.querySelector<HTMLElement>('tr[data-r="1"] .k2b-ste-rowMenu')!;
          grip.click();
          let menu: HTMLElement | null = null;
          for (let step = 0; step < 10 && !menu; step++) {
            await Promise.resolve();
            menu = document.querySelector<HTMLElement>(".k2b-ste-table-menu:popover-open");
          }
          if (!menu) throw new Error("The row menu did not open");
          const toggled = new Promise((resolve) => menu.addEventListener("toggle", resolve, { once: true }));
          menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          await toggled;
          return document.querySelectorAll(".k2b-ste-grip[data-open], [data-marked]").length;
        });
        expect(after).toBe(0);
        expect(await openMenu.count()).toBe(0);
        await cell(1, 0).hover();
        expect(await page.locator('.k2b-ste-columnMenu[data-c="0"]').isVisible()).toBe(true);
        await cell(1, 1).hover();
        expect(await page.locator('tr[data-r="1"] .k2b-ste-rowMenu').isVisible()).toBe(true);
        await page.locator('.k2b-ste-columnMenu[data-c="1"]').click();
        await openMenu.waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
    test.skipIf(name === "phone")("a press beside an open menu only closes it: focus, selection and marks stay", async () => {
      const { context, page, errors, cell, openMenu, focused } = await polish();
      try {
        const before = await page.evaluate(() => window.sharedComponentHarness.view.state.doc.toString());
        await cell(1, 0).click();
        await page.keyboard.press("Shift+F10");
        await openMenu.waitFor();
        await cell(2, 3).click();
        expect(await openMenu.count()).toBe(0);
        // Focus returns to the cell the menu came from as the menu closes.
        await page.waitForFunction(() => document.activeElement?.matches('[data-active-r="1"][data-active-c="0"] > .k2b-ste-field'));
        // A column grip marks its column only while its menu is open; the press beside it marks nothing new.
        await cell(1, 2).hover();
        await page.locator('.k2b-ste-columnMenu[data-c="2"]').click();
        await openMenu.waitFor();
        expect(await page.locator("td[data-marked], th[data-marked]").count()).toBe(6);
        expect(await openMenu.locator(".k2b-dropdown__label").first().textContent()).toBe("Spalte „Budget“");
        // The open menu covers the text below the table; press the paragraph above it.
        await page.getByText("Wer kümmert sich um was", { exact: false }).click();
        expect(await openMenu.count()).toBe(0);
        await page.waitForFunction(() => document.activeElement?.matches('[data-active-r="0"][data-active-c="2"] > .k2b-ste-field'));
        expect(await page.locator("[data-marked], .k2b-ste-grip[data-open]").count()).toBe(0);
        // Only that press is swallowed: after a release elsewhere, the next key activation still clicks.
        await page.evaluate(() => {
          const outside = document.getElementById("outside")!;
          outside.dataset.clicks = "0";
          outside.addEventListener("click", () => (outside.dataset.clicks = String(Number(outside.dataset.clicks) + 1)));
        });
        await cell(1, 0).click();
        await page.keyboard.press("Shift+F10");
        await openMenu.waitFor();
        const heading = (await page.getByText("Sommerfest 2027").boundingBox())!;
        await page.mouse.move(heading.x + 5, heading.y + 5);
        await page.mouse.down();
        await page.mouse.move(heading.x + 5, heading.y + 120);
        await page.mouse.up();
        expect(await openMenu.count()).toBe(0);
        await page.locator("#outside").focus();
        await page.keyboard.press("Enter");
        expect(await page.locator("#outside").getAttribute("data-clicks")).toBe("1");
        // Right-click opens at the pointer; Escape returns to its cell.
        await cell(3, 4).click({ button: "right" });
        await openMenu.waitFor();
        await page.keyboard.press("Escape");
        expect(await focused()).toBe("3,4");
        expect(await page.evaluate(() => window.sharedComponentHarness.view.state.doc.toString())).toBe(before);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
