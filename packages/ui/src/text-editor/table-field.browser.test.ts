import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/text-editor-browser-harness";

let browser: Browser;
let collected: string[] = [];
afterEach(() => {
  const errors = collected;
  collected = [];
  expect(errors).toEqual([]);
});
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [new URL("../../test/text-editor-browser-harness.ts", import.meta.url).pathname],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
  });
  if (!build.success) throw new AggregateError(build.logs, "Editor harness build failed");
  const bundle = await build.outputs[0]!.text();
  const css = await Bun.file(new URL("../styles/text-editor.css", import.meta.url)).text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/harness.js"
        ? new Response(bundle, { headers: { "content-type": "application/javascript" } })
        : new Response(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px;font-family:Arial;--k2b-text:#18181b;--k2b-surface:#fff;--k2b-border:#ddd;--k2b-accent:#2563eb;--k2b-accent-subtle:#eff6ff;--k2b-font-sans:Arial;--k2b-selected:rgb(37 99 235 / 12%);--k2b-hover:rgb(0 0 0 / 5%);--k2b-focus-ring:#2563eb;--k2b-focus-width:2px} ${css}</style></head><body class="k2b-ui"><div id="root" class="k2b-ste-host"></div><button id="after-editor">After editor</button><script src="/harness.js"></script></body></html>`,
            { headers: { "content-type": "text/html" } },
          ),
  });
  browser = await launchBrowser();
}, 30000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type Harness = Window["sharedEditorHarness"];
const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 } };
const open = async (doc?: string, options = desktop) => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  collected = pageErrors(page);
  await page.goto(server.url.href);
  await page.waitForSelector(".k2b-ste-cell");
  if (doc !== undefined) await page.evaluate((doc) => window.sharedEditorHarness.load(doc), doc);
  return page;
};
const cell = (page: Page, r: number, c: number) => page.locator(`.k2b-ste-cell[data-r="${r}"][data-c="${c}"]`);
const text = (page: Page) => page.evaluate(() => window.sharedEditorHarness.text());
const errors = (page: Page) => page.evaluate(() => window.sharedEditorHarness.errors());
const remote = (page: Page, run: (harness: Harness) => void) => page.evaluate(`(${run})(window.sharedEditorHarness)`);
/** The chosen cell and what the field is there for, as `1,0 chosen Paper`; the text is that of the field. */
const field = (page: Page) =>
  page.evaluate(() => {
    const field = document.activeElement as HTMLElement;
    if (!field.matches(".k2b-ste-field")) return field.className.split(" ")[0] || field.tagName;
    const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")!.dataset;
    return `${activeR},${activeC} ${field.dataset.state} ${field.textContent}`.trim();
  });
const range = (page: Page) =>
  page.locator("[aria-selected] > .k2b-ste-cell").evaluateAll((cells) => cells.map(({ dataset }) => `${dataset.r},${dataset.c}`));
const table = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.map((cell) => cell || " ").join(" | ")} |`).join("\n");
const small = `Before\n\n${table([
  ["A", "B", "C"],
  ["one", "two", "three"],
  ["four", "five", "six"],
])}\n\nAfter`;
const rowsOf = (page: Page) =>
  page
    .locator(".k2b-ste-table")
    .first()
    .locator("tr")
    .evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll<HTMLElement>(".k2b-ste-cell")].map((cell) => cell.dataset.raw!)));

test("a chosen cell takes over what is typed, and every key leads where a spreadsheet leads", async () => {
  const page = await open(small);
  const press = async (key: string, expected: string) => {
    await page.keyboard.press(key);
    expect(`${key}: ${await field(page)}`).toBe(`${key}: ${expected}`);
  };
  await cell(page, 1, 1).click();
  expect(await field(page)).toBe("1,1 chosen");
  await press("ArrowLeft", "1,0 chosen");
  await press("ArrowDown", "2,0 chosen");
  await press("End", "2,2 chosen");
  await press("Home", "2,0 chosen");
  await press("Shift+Tab", "1,2 chosen");
  await press("Tab", "2,0 chosen");
  await press("Control+ArrowUp", "0,0 chosen");
  await press("Control+ArrowRight", "0,2 chosen");
  await press("Control+ArrowDown", "2,2 chosen");
  await press("Control+ArrowLeft", "2,0 chosen");
  await press("ArrowUp", "1,0 chosen");
  expect(await text(page)).toBe(small);

  await page.keyboard.type("new");
  expect(await field(page)).toBe("1,0 over new");
  expect(await text(page)).toBe(small.replace("one", "new"));
  await press("ArrowRight", "1,1 chosen");
  await page.keyboard.type("down");
  await press("Enter", "2,1 chosen");
  await page.keyboard.type("x");
  await press("Tab", "2,2 chosen");
  await page.keyboard.type("gone");
  await press("Escape", "2,2 chosen");
  expect(await rowsOf(page)).toEqual([
    ["A", "B", "C"],
    ["new", "down", "three"],
    ["four", "x", "six"],
  ]);

  await press("Enter", "2,2 open six");
  await press("Shift+Enter", "2,2 open six");
  // The caret stays in the text, also where it ends.
  for (const key of ["ArrowDown", "ArrowRight", "Control+ArrowRight", "ArrowUp", "ArrowUp", "Control+ArrowLeft", "ArrowDown", "End"])
    await press(key, "2,2 open six");
  await press("ArrowLeft", "2,2 open six");
  await page.keyboard.type("-");
  expect(await field(page)).toBe("2,2 open si-x");
  await press("Escape", "2,2 chosen");
  await press("F2", "2,2 open six");
  await press("Tab", "3,0 chosen");
  await press("Escape", "cm-content");
  await page.keyboard.type("tail ");
  expect((await text(page)).endsWith("|\n\ntail \n\nAfter")).toBe(true);

  await cell(page, 0, 0).click();
  await press("ArrowUp", "cm-content");
  await cell(page, 3, 1).click();
  await press("ArrowDown", "cm-content");
});

test("a click chooses, a second one opens at the clicked letter, and a double click opens too", async () => {
  const page = await open(small);
  const place = (letters: number) =>
    cell(page, 1, 2).evaluate((cell, letters) => {
      const range = document.createRange();
      range.setStart(cell.firstChild!, 0);
      range.setEnd(cell.firstChild!, letters);
      const box = range.getBoundingClientRect();
      return { x: box.right, y: box.top + box.height / 2 };
    }, letters);
  await settled(page);
  const point = await place(2);
  await page.mouse.click(point.x, point.y);
  expect(await field(page)).toBe("1,2 chosen");
  await page.mouse.click(point.x, point.y);
  await page.keyboard.type("-");
  expect(await field(page)).toBe("1,2 open th-ree");
  await cell(page, 2, 0).dblclick();
  expect(await field(page)).toBe("2,0 open four");
  // Also in the first column, which lies above the others, a press in the open text places the caret.
  await settled(page);
  const [from, to] = await cell(page, 2, 0).evaluate((cell) => {
    const range = document.createRange();
    return [1, 3].map((letters) => {
      range.setStart(cell.firstChild!, 0);
      range.setEnd(cell.firstChild!, letters);
      const box = range.getBoundingClientRect();
      return { x: box.right, y: box.top + box.height / 2 };
    });
  });
  await page.mouse.move(from!.x, from!.y);
  await page.mouse.down();
  await page.mouse.move(to!.x, to!.y, { steps: 4 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("ou");
  expect(await field(page)).toBe("2,0 open four");
  // The first click in a cell without letters below the pointer.
  await cell(page, 1, 0).click({ position: { x: 60, y: 10 } });
  expect(await field(page)).toBe("1,0 chosen");
});

test("Ctrl+Home, Ctrl+End and a click go on in the text, and the next letters arrive there", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("1");
  await cell(page, 1, 1).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("2");
  await cell(page, 1, 1).click();
  await page.locator(".cm-line", { hasText: "Before" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("3");
  expect(await field(page)).toBe("cm-content");
  expect(await text(page)).toBe(`1${small.replace("Before", "Before3")}2`);
});

test("first click in a fresh note into the empty part of a cell: what is typed lands in this cell", async () => {
  const page = await open(small);
  await settled(page);
  const box = (await cell(page, 1, 1).boundingBox())!;
  await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2);
  await page.keyboard.type("typed");
  expect(await text(page)).toBe(small.replace("two", "typed"));
});

test.each([
  ["1440 px", desktop],
  ["390 px", phone],
])(
  "nothing moves at %s when a cell is chosen, typed over or opened, and the field has the box and the font of its cell",
  async (_name, options) => {
    const long = "a long text that needs more than one line in its column ".repeat(3).trim();
    const source = `Before\n\n${table([
      ["Title", "Right", "**Bold** title", "Empty"],
      ["one", "12", long, ""],
      ["`code`", "3", "[link](https://example.com)", ""],
    ]).replace("| --- | --- |", "| --- | ---: |")}\n\nAfter`;
    const page = await open(source, options);
    const boxes = () =>
      page.locator("th, td, .cm-line").evaluateAll((all) =>
        all.map((element) => {
          const { left, top, width, height } = element.getBoundingClientRect();
          // A narrow window scrolls the grid to the chosen cell.
          return [
            left + (element.closest(".k2b-ste-table")?.scrollLeft ?? 0) * Number((element as HTMLTableCellElement).cellIndex > 0),
            top,
            width,
            height,
          ]
            .map((value) => Math.round(value * 10) / 10)
            .join(" ");
        }),
      );
    await settled(page);
    const before = await boxes();
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 4; c++) {
        // A finger points at nothing before it taps.
        if (options !== phone) {
          await hoverInPlace(cell(page, r, c), { x: 4, y: 4 });
          await settled(page);
          expect([r, c, "hovered", ...(await boxes())]).toEqual([r, c, "hovered", ...before]);
        }
        await cell(page, r, c).click({ position: { x: 4, y: 4 } });
        await settled(page);
        expect([r, c, "chosen", ...(await boxes())]).toEqual([r, c, "chosen", ...before]);
        await page.keyboard.press("F2");
        await settled(page);
        expect([r, c, "open", ...(await boxes())]).toEqual([r, c, "open", ...before]);
        await settled(page);
        const looks = await page.evaluate(() => {
          const field = document.activeElement as HTMLElement;
          const { activeR, activeC } = field.closest<HTMLElement>(".k2b-ste-table")!.dataset;
          const cell = document.querySelector(`.k2b-ste-cell[data-r="${activeR}"][data-c="${activeC}"]`)!;
          const look = (element: Element) => {
            const { fontFamily, fontSize, fontWeight, lineHeight, padding, textAlign } = getComputedStyle(element);
            return [fontFamily, fontSize, fontWeight, lineHeight, padding, textAlign].join(" / ");
          };
          const [own, drawn] = [field.getBoundingClientRect(), cell.getBoundingClientRect()];
          return {
            field: look(field),
            cell: look(cell),
            left: own.left - drawn.left,
            top: own.top - drawn.top,
            width: own.width - drawn.width,
          };
        });
        expect(looks.field).toBe(looks.cell);
        expect(Math.max(...[looks.left, looks.top, looks.width].map(Math.abs))).toBeLessThan(0.6);
        await page.keyboard.press("Escape");
      }
    // Out of the table and its cell, everything still stands there.
    await page.keyboard.press("Escape");
    await page.mouse.move(0, 0);
    await settled(page);
    expect(["left", ...(await boxes())]).toEqual(["left", ...before]);
    // The row grows with the text exactly as the drawn cell does.
    await cell(page, 1, 0).click();
    await page.keyboard.insertText(
      "many words in this narrow column make the row higher line by line until it is higher than the long text beside it. ".repeat(2),
    );
    await settled(page);
    const heights = await page.evaluate(() => {
      const cell = document.querySelector('.k2b-ste-cell[data-r="1"][data-c="0"]')!;
      return [document.activeElement!.getBoundingClientRect().height, cell.getBoundingClientRect().height];
    });
    expect(Math.abs(heights[0]! - heights[1]!)).toBeLessThan(1);
  },
  // It chooses and opens every cell, and waits for the page after each step.
  20_000,
);

test.each([
  ["1440 px", desktop],
  ["390 px", phone],
])("at %s the handles lie above the frame of a chosen row and column and nothing shows through them", async (_name, options) => {
  const page = await open(small, options);
  for (const dark of [false, true]) {
    if (dark)
      await page.addStyleTag({ content: "body { background: #111; --k2b-surface: #18181b !important; --k2b-text: #eee !important; }" });
    for (const grip of [".k2b-ste-columnMenu[data-c='1']", "tr[data-r='1'] .k2b-ste-rowMenu"]) {
      await cell(page, 1, 1).click();
      await page.locator(grip).click();
      await settled(page);
      const seen = await page.locator(grip).evaluate((grip) => {
        const pill = grip.firstElementChild!;
        const box = pill.getBoundingClientRect();
        const { backgroundColor } = getComputedStyle(pill);
        return {
          top: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(".k2b-ste-grip") === grip,
          solid: /^rgb\(/.test(backgroundColor),
          above: Number(getComputedStyle(grip).zIndex) > Number(getComputedStyle(document.querySelector(".k2b-ste-field")!).zIndex),
        };
      });
      expect(seen).toEqual({ top: true, solid: true, above: true });
    }
    expect(await range(page)).toEqual(["1,0", "1,1", "1,2"]);
  }
  // The first column is a layer of its own, also while the text of a cell in it is open.
  const met = () =>
    page.evaluate(() =>
      ["tr[data-r='1'] .k2b-ste-rowMenu", ".k2b-ste-columnMenu[data-c='0']", ".k2b-ste-columnArrow[data-c='0']"].map((selector) => {
        const grip = document.querySelector(selector)!;
        const { left, top, right, bottom } = grip.firstElementChild!.getBoundingClientRect();
        // The side of a pill that lies over the cell, and the middle of the arrow.
        const at = selector.includes("rowMenu") ? [right - 3, (top + bottom) / 2] : [(left + right) / 2, bottom - 3];
        return document.elementFromPoint(at[0]!, at[1]!)?.closest(".k2b-ste-grip") === grip;
      }),
    );
  for (const r of [1, 0]) {
    await cell(page, r, 0).click();
    for (const state of ["chosen", "open"]) {
      if (state === "open") await page.keyboard.press("F2");
      await settled(page);
      // The grip of row 1 only shows with a cell of that row.
      expect([r, state, ...(await met())]).toEqual([r, state, r === 1, true, true]);
    }
    await page.keyboard.press("Escape");
  }
});

/** The chosen cells, or the cell where a reader is. */
const framed = `.k2b-ste-table:not([data-readonly="1"]) [aria-selected], .k2b-ste-table[data-readonly="1"] :is(th, td):focus-within`;
/** How many pixels of the frame are drawn across each side of these cells, in CSS pixels. */
const drawnFrame = async (page: Page) => {
  const clip = await page.evaluate((framed) => {
    const chosen = [...document.querySelectorAll(framed)].map((cell) => cell.getBoundingClientRect());
    const [x, y] = [Math.min(...chosen.map((box) => box.left)), Math.min(...chosen.map((box) => box.top))].map((at) => Math.floor(at) - 8);
    const [right, bottom] = [Math.max(...chosen.map((box) => box.right)), Math.max(...chosen.map((box) => box.bottom))];
    return { x: x!, y: y!, width: Math.ceil(right + 8 - x!), height: Math.ceil(bottom + 8 - y!) };
  }, framed);
  const picture = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(
    async ({ picture, clip, framed }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${picture}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      canvas.drawImage(image, 0, 0);
      const scale = devicePixelRatio;
      const chosen = [...document.querySelectorAll(framed)].map((cell) => cell.getBoundingClientRect());
      const [left, top] = [Math.min(...chosen.map((box) => box.left)), Math.min(...chosen.map((box) => box.top))];
      const [right, bottom] = [Math.max(...chosen.map((box) => box.right)), Math.max(...chosen.map((box) => box.bottom))];
      // The focus ring of this page is #2563eb. The places lie beside the pills in the middle of a side.
      const count = (x: number, y: number, along: "x" | "y") => {
        const [width, height] = along === "x" ? [8 * scale, 1] : [1, 8 * scale];
        const from = [x - clip.x - (along === "x" ? 4 : 0), y - clip.y - (along === "y" ? 4 : 0)].map((value) => Math.round(value * scale));
        const { data } = canvas.getImageData(from[0]!, from[1]!, width, height);
        let found = 0;
        for (let at = 0; at < data.length; at += 4)
          if (Math.abs(data[at]! - 37) + Math.abs(data[at + 1]! - 99) + Math.abs(data[at + 2]! - 235) < 12) found++;
        return found / scale;
      };
      return {
        left: count(left, top + 3, "x"),
        right: count(right, top + 3, "x"),
        top: count(left + 8, top, "y"),
        bottom: count(left + 8, bottom, "y"),
      };
    },
    { picture, clip, framed },
  );
};
const whole = { left: 2, right: 2, top: 2, bottom: 2 };

test.each([
  [4, 1440, desktop],
  [14, 1440, desktop],
  [4, 390, phone],
  [14, 390, phone],
])("in every one of %i columns at %i px the frame of the selection is drawn 2 px wide on all sides", async (columns, _width, options) => {
  const row = (r: number) => Array.from({ length: columns }, (_, c) => (c ? `word ${r}.${c}` : `Row ${r}`));
  const page = await open(`Before\n\n${table([row(0), row(1), row(2), row(3)])}\n\nAfter`, { ...options, deviceScaleFactor: 2 });
  await cell(page, 1, 0).click();
  // To the last column and back, so that every cell comes from both edges of a table that scrolls.
  const there = Array.from({ length: columns }, (_, c) => c);
  const way = [...there, ...there.slice(0, -1).reverse()];
  for (const [step, c] of way.entries()) {
    if (step) await page.keyboard.press(c > way[step - 1]! ? "ArrowRight" : "ArrowLeft");
    await settled(page);
    expect([step, "chosen", await field(page), await drawnFrame(page)]).toEqual([step, "chosen", `1,${c} chosen`, whole]);
    if (step > 2) continue;
    await page.keyboard.press("F2");
    await settled(page);
    expect([step, "open", await drawnFrame(page)]).toEqual([step, "open", whole]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Shift+ArrowDown");
    await settled(page);
    expect([step, "range", await drawnFrame(page)]).toEqual([step, "range", whole]);
    await cell(page, 3, c).click();
    await cell(page, 1, c).click();
  }
});

test.each([
  [1440, desktop],
  [390, phone],
])("at %i px the frame is 2 px wide on all sides in the head too, and for a reader", async (_width, options) => {
  const page = await open(small, { ...options, deviceScaleFactor: 2 });
  for (const who of ["writer", "reader"]) {
    if (who === "reader") await page.evaluate(() => window.sharedEditorHarness.readOnly(true));
    for (const r of [0, 1])
      for (const c of [0, 1, 2]) {
        await cell(page, r, c).click();
        await settled(page);
        expect([who, r, c, await drawnFrame(page)]).toEqual([who, r, c, whole]);
      }
  }
});

const edges = (page: Page) =>
  page.evaluate(() => {
    const table = document.querySelector(".k2b-ste-table table")!.getBoundingClientRect();
    const content = document.querySelector(".cm-content")!.getBoundingClientRect();
    return { left: table.left - content.left, right: content.right - table.right };
  });
const columnWidths = (page: Page) =>
  page.locator(".k2b-ste-table tr:first-child > *").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));

test.each([
  ["1440 px", desktop],
  ["390 px", phone],
])("at %s every table is as wide as the text, and its columns share the room by what stands in them", async (_name, options) => {
  const narrow = options === phone;
  for (const columns of [2, 12]) {
    const names = Array.from({ length: columns }, (_, c) => `T${c}`);
    const page = await open(`Before\n\n${table([names, names.map((_, c) => (c ? "1" : "some more words"))])}\n\nAfter`, options);
    await settled(page);
    const { left, right } = await edges(page);
    // Its left line stands on the edge of the text, and only the strip for another column lies beside it.
    expect(Math.abs(left)).toBeLessThan(0.6);
    if (columns === 2) expect(Math.abs(right - (narrow ? 0 : 24))).toBeLessThan(1);
    else expect(right).toBeLessThan(narrow ? 0 : 25);
    const before = await columnWidths(page);
    expect(Math.min(...before)).toBeGreaterThanOrEqual(84);
    expect(before[0]!).toBeGreaterThan(before[1]!);

    // No letter moves a column. The key that ends the writing lets them share the room anew.
    await cell(page, 1, 1).click();
    for (const letter of "three longer words") {
      await page.keyboard.type(letter);
      await settled(page);
      expect(await columnWidths(page)).toEqual(before);
    }
    await page.keyboard.press("Enter");
    await settled(page);
    const after = await columnWidths(page);
    expect(after[1]!).toBeGreaterThan(before[1]!);
    if (columns === 2) expect(Math.abs((await edges(page)).right - (narrow ? 0 : 24))).toBeLessThan(1);

    // A press ends it too, and nothing moves below the pointer.
    await cell(page, 1, 1).click();
    await page.keyboard.type("x");
    await cell(page, 0, 0).click();
    await settled(page);
    expect(await columnWidths(page)).toEqual(after);
    // The next key does not catch up on that either: only what ends the writing does.
    await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await columnWidths(page)).toEqual(after);

    // In another window the table is as wide as the text again, also while a cell of it is chosen.
    if (columns === 12) continue;
    for (const width of [700, 1200]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForFunction(
        (end) => {
          const table = document.querySelector(".k2b-ste-table table")!.getBoundingClientRect();
          return Math.abs(document.querySelector(".cm-content")!.getBoundingClientRect().right - table.right - end) < 1;
        },
        width < 1024 ? 0 : 24,
      );
      await settled(page);
      const frame = await page.evaluate(() => {
        const [field, cell] = [".k2b-ste-field", "[aria-selected] > .k2b-ste-cell"].map((selector) =>
          document.querySelector(selector)!.getBoundingClientRect(),
        );
        return [field!.left - cell!.left, field!.top - cell!.top, field!.width - cell!.width, field!.height - cell!.height];
      });
      expect(Math.max(...frame.map(Math.abs))).toBeLessThan(0.6);
    }
  }
});

test("in a long table no key moves the columns, because that would measure every cell", async () => {
  const rows = Array.from({ length: 13 }, (_, r) => Array.from({ length: 8 }, (_, c) => `${r}.${c}`));
  const page = await open(table(rows));
  await cell(page, 1, 1).click();
  await settled(page);
  const before = await columnWidths(page);
  await page.keyboard.type("three longer words");
  await page.keyboard.press("Enter");
  await settled(page);
  expect(await cell(page, 1, 1).textContent()).toBe("three longer words");
  expect(await columnWidths(page)).toEqual(before);
});

test.each([
  ["1440 px", desktop],
  ["390 px", phone],
])("at %s every cell has lines of 1 px on all sides, and its text wraps at the same width in every state", async (_name, options) => {
  const wrap = options === phone ? 208 : 420;
  const long = "many words that go on and on ".repeat(8).trim();
  const source = table([
    ["Left", "Right", "Middle"],
    [long, long, long],
  ]).replace("| --- | --- | --- |", "| --- | ---: | :---: |");
  const page = await open(source, { ...options, viewport: { width: options === phone ? 390 : 1900, height: 844 } });
  const looks = () =>
    page.locator(".k2b-ste-table :is(th, td)").evaluateAll((all) =>
      all.map((cell) => {
        const style = getComputedStyle(cell);
        const range = new Range();
        range.selectNodeContents(cell.querySelector(".k2b-ste-cell")!);
        const lines = [...range.getClientRects()];
        return {
          lines: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].join(" "),
          wide: Math.max(...lines.map(({ width }) => width)),
          words: lines.map(({ left, top }) => `${Math.round(left * 2) / 2},${Math.round(top * 2) / 2}`).join(" "),
        };
      }),
    );
  await settled(page);
  const before = await looks();
  expect(before.map(({ lines }) => lines)).toEqual([
    "1px 1px 1px 1px",
    "1px 1px 1px 0px",
    "1px 1px 1px 0px",
    "0px 1px 1px 1px",
    "0px 1px 1px 0px",
    "0px 1px 1px 0px",
  ]);
  for (const { wide } of before.slice(3)) {
    expect(wide).toBeLessThanOrEqual(wrap - 20);
    expect(wide).toBeGreaterThan(wrap - 80);
  }
  await cell(page, 0, 0).click();
  await settled(page);
  expect(await looks()).toEqual(before);
});

test("code and bold words make no row of a table higher than plain text does", async () => {
  const page = await open(table([["A"], ["plain"], ["`code`"], ["some `code` and **bold** words"], ["**bold**"]]));
  await settled(page);
  const rows = await page.locator(".k2b-ste-table tr").evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
  // 22 px of text, 7 px above and below it, and the line; the first row has a line above it as well.
  expect(rows).toEqual([38, 37, 37, 37, 37]);
});

test("the arrow of a column stands beside its title, shows with the grips and opens the same menu at once", async () => {
  const source = table([
    ["Left", "Right", "C"],
    ["one", "2", "three"],
  ]).replace("| --- | --- |", "| --- | ---: |");
  const page = await open(source);
  await page.evaluate(() => {
    (window as { menus?: unknown[] }).menus = [];
    document.addEventListener("k2b-ste-cell-menu", (event) => {
      const { cell, scope } = (event as CustomEvent<{ cell: HTMLElement; scope: string }>).detail;
      (window as { menus?: unknown[] }).menus!.push(`${cell.dataset.r},${cell.dataset.c} ${scope}`);
    });
  });
  const menus = () => page.evaluate(() => (window as { menus?: unknown[] }).menus!.splice(0));
  const arrow = (c: number) => page.locator(`.k2b-ste-columnArrow[data-c="${c}"]`);
  const shown = () =>
    page
      .locator(".k2b-ste-grip")
      .evaluateAll((grips) =>
        grips.flatMap((grip) => (getComputedStyle(grip).visibility === "visible" ? [[...grip.classList].at(-1)!.slice(8)] : [])),
      );
  await settled(page);
  expect(await shown()).toEqual([]);
  // Nowhere in a title, also where it ends on the right.
  for (const c of [0, 1]) {
    const gap = await arrow(c).evaluate((arrow) => {
      const range = new Range();
      range.selectNodeContents(arrow.parentElement!.querySelector(".k2b-ste-cell")!);
      const [title, box] = [range.getBoundingClientRect(), arrow.getBoundingClientRect()];
      return { size: [box.width, box.height], gap: Math.max(title.left - box.right, box.left - title.right) };
    });
    expect(gap.size).toEqual([24, 24]);
    expect(gap.gap).toBeGreaterThanOrEqual(0);
  }
  expect(await arrow(1).evaluate((arrow) => arrow.getBoundingClientRect().left - arrow.parentElement!.getBoundingClientRect().left)).toBe(
    4,
  );

  await cell(page, 1, 1).hover();
  await settled(page);
  expect(await shown()).toEqual(["columnMenu", "columnArrow", "rowMenu"]);
  // A press right after another one, and one while a cell is being written in.
  await arrow(1).click();
  expect(await menus()).toEqual(["0,1 column"]);
  await cell(page, 1, 2).click();
  await page.keyboard.type("new");
  await arrow(2).click();
  expect(await menus()).toEqual(["0,2 column"]);
  expect(await range(page)).toEqual(["0,2", "1,2"]);
  expect((await rowsOf(page))[1]).toEqual(["one", "2", "new"]);
  await page.locator(".k2b-ste-columnMenu[data-c='2']").click();
  expect(await menus()).toEqual(["0,2 column"]);
  // Away from the table only the grips of the chosen cell stay.
  await page.mouse.move(700, 700);
  await settled(page);
  expect(await shown()).toEqual(["rowMenu", "columnMenu", "columnArrow"]);
});

test("ranges: Shift, dragging and Ctrl+A; copy, cut, paste and Delete work on them", async () => {
  const page = await open(small);
  const clip = (type: "copy" | "cut") =>
    page.evaluate((type) => {
      const data = new DataTransfer();
      document.activeElement!.dispatchEvent(new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }));
      return Object.fromEntries([...data.types].map((type) => [type, data.getData(type)]));
    }, type);
  const paste = (data: Record<string, string>) =>
    page.evaluate((entries) => {
      const data = new DataTransfer();
      for (const [type, value] of Object.entries(entries)) data.setData(type, value);
      document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, data);
  await cell(page, 1, 0).click();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  expect(await range(page)).toEqual(["1,0", "1,1", "2,0", "2,1"]);
  const copied = await clip("copy");
  expect(copied["text/plain"]).toBe("one\ttwo\nfour\tfive");
  await cell(page, 2, 2).click();
  await paste(copied);
  expect(await rowsOf(page)).toEqual([
    ["A", "B", "C", ""],
    ["one", "two", "three", ""],
    ["four", "five", "one", "two"],
    ["", "", "four", "five"],
  ]);
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);

  // Another page can write the type of copied cells as well. What is no cell counts as text.
  await cell(page, 1, 0).click();
  for (const cells of ["{", "[]", "[[1]]", JSON.stringify([["a\n\nb"]])]) {
    await paste({ "text/plain": "plain", "application/x-k2b-cells": cells });
    expect((await rowsOf(page))[1]).toEqual(["plain", "two", "three"]);
    await page.keyboard.press("Control+z");
    expect(await text(page)).toBe(small);
  }

  await settled(page);
  const [from, to] = [(await cell(page, 1, 1).boundingBox())!, (await cell(page, 2, 2).boundingBox())!];
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 10, to.y + 10, { steps: 4 });
  await page.mouse.up();
  expect(await range(page)).toEqual(["1,1", "1,2", "2,1", "2,2"]);
  expect((await clip("cut"))["text/plain"]).toBe("two\tthree\nfive\tsix");
  expect((await rowsOf(page)).slice(1)).toEqual([
    ["one", "", ""],
    ["four", "", ""],
  ]);
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);
  await page.keyboard.press("Control+a");
  expect((await range(page)).length).toBe(9);
  await page.keyboard.press("Delete");
  expect((await rowsOf(page)).flat().join("")).toBe("");
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);
  // 30 rows and 10 columns beside the edge are one step too.
  await cell(page, 2, 2).click();
  await paste({
    "text/plain": Array.from({ length: 30 }, (_, r) => Array.from({ length: 10 }, (_, c) => `r${r}c${c}`).join("\t")).join("\n"),
  });
  const pasted = await rowsOf(page);
  expect([pasted.length, pasted[0]!.length, pasted[2]![2], pasted[31]![11]]).toEqual([32, 12, "r0c0", "r29c9"]);
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);
});

test("writing in one cell is one undo step, whatever it holds, and the field goes to the cell that changed", async () => {
  const page = await open(small);
  await cell(page, 1, 0).click();
  await page.keyboard.type("first words");
  await page.keyboard.press("Tab");
  await page.keyboard.type("second");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small.replace("one", "first words"));
  expect(await field(page)).toBe("1,1 chosen");
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small);
  expect(await field(page)).toBe("1,0 chosen");
  await page.keyboard.press("Control+Shift+z");
  expect(await text(page)).toBe(small.replace("one", "first words"));
  await page.keyboard.press("Delete");
  await page.keyboard.press("Control+z");
  expect(await text(page)).toBe(small.replace("one", "first words"));
});

test("Escape takes back what this person wrote and keeps what somebody else wrote in the same cell meanwhile", async () => {
  const page = await open(small);
  await cell(page, 1, 1).click();
  await page.keyboard.press("F2");
  await page.keyboard.type(" mine");
  await remote(page, (harness) => harness.remote(harness.text().indexOf("two"), "their "));
  expect(await field(page)).toBe("1,1 open their two mine");
  await page.keyboard.type("!");
  expect(await text(page)).toBe(small.replace("two", "their two mine!"));
  await page.keyboard.press("Escape");
  expect(await text(page)).toBe(small.replace("two", "their two"));
  // Typing over takes the old text away for everybody; Escape brings it back beside the new words of the other person.
  await cell(page, 1, 2).click();
  await page.keyboard.type("mine");
  await remote(page, (harness) => harness.remote(harness.text().indexOf("mine") + 4, " theirs"));
  await page.keyboard.press("Escape");
  const last = (await rowsOf(page))[1]![2]!;
  expect(last).toContain("three");
  expect(last).toContain("theirs");
  expect(last).not.toContain("mine");
});

test("the field follows its cell through rows and columns that others insert, move and delete", async () => {
  const page = await open(small);
  await cell(page, 2, 1).click();
  await page.keyboard.type("x");
  const steps: [Parameters<Harness["remoteStructure"]>, string][] = [
    [["insertRow", 0], "3,1"],
    [["insertColumn", 0], "3,2"],
    [["deleteRow", 1], "2,2"],
    [["moveRow", 2, 1], "1,2"],
    [["moveColumn", 2, 1], "1,1"],
    [["moveColumn", 1, 2], "1,2"],
    [["swapColumn", 2, 1], "1,1"],
    [["swapColumn", 1, 2], "1,2"],
    // The neighbor moves instead.
    [["moveColumn", 3, 2], "1,3"],
    [["moveColumn", 2, 3], "1,2"],
    [["moveRow", 2, 1], "2,2"],
    [["deleteColumn", 0], "2,1"],
  ];
  let typed = "x";
  for (const [[change, at, to], place] of steps) {
    await page.evaluate(([change, at, to]) => window.sharedEditorHarness.remoteStructure(change, at, to), [change, at, to] as const);
    expect(`${change} ${at} ${await field(page)}`).toBe(`${change} ${at} ${place} over ${typed}`);
    await page.keyboard.type("y");
    typed += "y";
  }
  expect((await rowsOf(page)).flat().filter((cell) => cell.includes("y"))).toEqual([typed]);
  expect(await errors(page)).toEqual([]);
  await page.evaluate(() => window.sharedEditorHarness.remoteStructure("deleteColumn", 1));
  await page.keyboard.type("lost");
  expect((await text(page)).includes("lost")).toBe(false);
  // The message comes at once, and the text with all its letters as soon as the person stops.
  expect(await errors(page)).toEqual(["cellRemoved"]);
  await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 1);
  expect(await errors(page)).toEqual(["cellRemoved", `recovery:${typed}lost`]);
  // An arrow key goes on where the cell was.
  await page.keyboard.press("ArrowDown");
  expect(await field(page)).toBe("2,1 chosen");
});

const moves: [name: string, change: Parameters<Harness["remoteStructure"]>, place: [number, number]][] = [
  ["a row down", ["moveRow", 1, 2], [2, 1]],
  ["a row up", ["moveRow", 2, 1], [2, 1]],
  ["a column left", ["moveColumn", 1, 0], [1, 0]],
  ["a column right", ["moveColumn", 1, 2], [1, 2]],
  ["a column left, cell by cell", ["swapColumn", 1, 0], [1, 0]],
  ["a column right, cell by cell", ["swapColumn", 1, 2], [1, 2]],
];
for (const opened of [false, true])
  test(`Escape brings the old content back in the place where the cell stands now: ${opened ? "opened" : "typed over"}`, async () => {
    const page = await open(small);
    for (const [name, change, [r, c]] of moves)
      for (const later of ["", "def"]) {
        await page.evaluate((doc) => window.sharedEditorHarness.load(doc), small);
        await cell(page, 1, 1).click();
        if (opened) await page.keyboard.press("F2");
        await page.keyboard.type("abc ");
        await page.evaluate((change) => window.sharedEditorHarness.remoteStructure(...change), change);
        const moved = (await rowsOf(page)).map((row) => row.map((cell) => (cell.endsWith("abc") ? "two" : cell)));
        const typed = `${opened ? "two" : ""}abc ${later}`;
        await page.keyboard.type(later);
        expect(`${name}: ${await field(page)}`).toBe(`${name}: ${`${r},${c} ${opened ? "open" : "over"} ${typed}`.trim()}`);
        await page.keyboard.press("Escape");
        expect({ name, rows: await rowsOf(page) }).toEqual({ name, rows: moved });
        expect(moved[r]![c]).toBe("two");
        expect(await field(page)).toBe(`${r},${c} chosen`);
        expect((await text(page)).split("\n").length).toBe(small.split("\n").length);
      }
    expect(await errors(page)).toEqual([]);
  }, 30_000);

test("a cell, a row, a column or the whole table goes: everything typed comes back, also the letters after that", async () => {
  const page = await open(small);
  for (const change of [
    ["deleteRow", 1],
    ["deleteColumn", 1],
    ["deleteTable", 0],
  ] as const)
    for (const opened of [false, true]) {
      await page.evaluate((doc) => window.sharedEditorHarness.load(doc), small);
      await cell(page, 1, 1).click();
      if (opened) await page.keyboard.press("F2");
      await page.keyboard.type("abc");
      await page.evaluate(([change, at]) => window.sharedEditorHarness.remoteStructure(change, at), change);
      const left = await text(page);
      expect(await errors(page)).toEqual(["cellRemoved"]);
      for (const letter of "def") {
        await page.keyboard.type(letter);
        await page.waitForTimeout(40);
      }
      await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 1);
      expect({ change, errors: await errors(page), text: await text(page) }).toEqual({
        change,
        errors: ["cellRemoved", `recovery:${opened ? "two" : ""}abcdef`],
        text: left,
      });
    }
  // Who had only chosen the cell lost nothing, so there is nothing to say before they type.
  for (const change of [
    ["deleteRow", 1],
    ["deleteTable", 0],
  ] as const) {
    await page.evaluate((doc) => window.sharedEditorHarness.load(doc), small);
    await cell(page, 1, 1).click();
    await page.evaluate(([change, at]) => window.sharedEditorHarness.remoteStructure(change, at), change);
    const left = await text(page);
    await page.waitForTimeout(1_100);
    expect(await errors(page)).toEqual([]);
    await page.keyboard.type("abc");
    await page.waitForFunction(() => window.sharedEditorHarness.errors().length > 1);
    expect({ change, errors: await errors(page), text: await text(page) }).toEqual({
      change,
      errors: ["recovery:abc", "cellRemoved"],
      text: left,
    });
  }
  // Leaving at once gives it back at once, and a click into the text goes on there.
  await page.evaluate((doc) => window.sharedEditorHarness.load(doc), small);
  await cell(page, 1, 1).click();
  await page.keyboard.type("abc");
  await page.evaluate(() => window.sharedEditorHarness.remoteStructure("deleteTable", 0));
  await page.locator(".cm-line", { hasText: "After" }).click();
  expect(await errors(page)).toEqual(["cellRemoved", "recovery:abc"]);
  expect(await page.locator(".k2b-ste-field").count()).toBe(0);
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  expect(await text(page)).toEndWith("After!");
}, 30_000);

test("the table goes and the person presses in the text: what they typed comes back at once, also where timers are late", async () => {
  const page = await open(small);
  await page.evaluate(() => {
    const later = window.setTimeout.bind(window);
    window.setTimeout = ((run: () => void, after = 0) => later(run, after + 400)) as typeof window.setTimeout;
  });
  for (const opened of [false, true]) {
    await page.evaluate((doc) => window.sharedEditorHarness.load(doc), small);
    await cell(page, 1, 1).click();
    if (opened) await page.keyboard.press("F2");
    await page.keyboard.type("abc");
    await page.evaluate(() => window.sharedEditorHarness.remoteStructure("deleteTable", 0));
    await page.locator(".cm-line", { hasText: "After" }).click();
    expect(await errors(page)).toEqual(["cellRemoved", `recovery:${opened ? "two" : ""}abc`]);
  }
}, 20_000);

test("a cell that was open is open again after undo, redo and something else that took the focus", async () => {
  const long = "a long text that took a while to write";
  const page = await open(small.replace("two", long));
  const goesOn = async (expected: string) => {
    expect(await field(page)).toBe(`1,1 open ${expected}`);
    await page.keyboard.type("xyz");
    expect((await rowsOf(page))[1]![1]).toBe(`${expected}xyz`);
    await page.keyboard.press("Escape");
    expect((await rowsOf(page))[1]![1]).toBe(expected);
    await page.keyboard.press("F2");
  };
  await cell(page, 1, 1).click();
  await page.keyboard.press("F2");
  // Without anything to take back, too.
  await page.keyboard.press("Control+z");
  await goesOn(long);
  await page.keyboard.type(" abc");
  await page.keyboard.press("Control+z");
  expect(await field(page)).toBe(`1,1 open ${long}`);
  await page.keyboard.press("Control+Shift+z");
  await goesOn(`${long} abc`);
  await page.locator("#after-editor").focus();
  expect(await page.locator(".k2b-ste-field[data-state]").count()).toBe(0);
  await page.locator(".k2b-ste-field").focus();
  await goesOn(`${long} abc`);
  await page.keyboard.press("Tab");
  // What a person typed over a cell stays as well.
  await page.keyboard.type("new");
  await page.locator("#after-editor").focus();
  await page.locator(".k2b-ste-field").focus();
  await page.keyboard.type("er");
  expect((await rowsOf(page))[1]![2]).toBe("newer");
  // A step in another cell leads there.
  await page.keyboard.press("Tab");
  await page.keyboard.press("F2");
  await page.keyboard.press("Control+z");
  expect(await field(page)).toMatch(/^1,2 chosen/);
}, 20_000);

test("a composed word at the very first key replaces the content once", async () => {
  const page = await open(small);
  await cell(page, 1, 0).click();
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    await remote(page, (harness) => harness.remote(harness.text().indexOf("two"), "their "));
    await cdp.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "日本" });
  } else
    await page.evaluate(() => {
      const field = document.activeElement!;
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      field.textContent = "に";
      window.sharedEditorHarness.remote(window.sharedEditorHarness.text().indexOf("two"), "their ");
      field.textContent = "日本";
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
    });
  expect(await text(page)).toBe(small.replace("one", "日本").replace("two", "their two"));
  await page.keyboard.press("Tab");
  expect(await field(page)).toBe("1,1 chosen");
});

for (const [theirs, left, told] of [
  ["", "| c | new |", []],
  ["zz", "| c | zz |", ["recovery:new"]],
] as const)
  test(`a composed word in a cell that its row lacks stays when somebody else adds the cell ${theirs ? "with a text" : "empty"}`, async () => {
    const short = "| A | B |\n| --- | --- |\n| c |";
    const page = await open(short);
    await cell(page, 1, 1).click();
    await page.keyboard.press("F2");
    const add = `((harness) => harness.remote(harness.text().length, ${JSON.stringify(theirs ? ` ${theirs} |` : "  |")}))(window.sharedEditorHarness)`;
    if (browserName === "chromium") {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", { text: "n", selectionStart: 1, selectionEnd: 1 });
      await page.evaluate(add);
      await cdp.send("Input.imeSetComposition", { text: "ne", selectionStart: 2, selectionEnd: 2 });
      await cdp.send("Input.insertText", { text: "new" });
    } else
      await page.evaluate((add) => {
        const write = (text: string) => {
          document.activeElement!.textContent = text;
          document.activeElement!.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
        };
        document.activeElement!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        write("n");
        (0, eval)(add);
        write("new");
        document.activeElement!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "new" }));
      }, add);
    await page.waitForFunction((count) => window.sharedEditorHarness.errors().length >= count, told.length);
    expect(await errors(page)).toEqual([...told]);
    expect((await text(page)).replace(/ +/g, " ")).toBe(short.replace("| c |", left));
    // The person is still in the cell, and sees what stands there now.
    expect(await field(page)).toBe(`1,1 open ${theirs || "new"}`);
  });

test("who has opened a cell that its row lacks writes on in the text that somebody else puts there", async () => {
  const short = "| A | B |\n| --- | --- |\n| c |";
  const page = await open(short);
  await cell(page, 1, 1).click();
  await page.keyboard.press("F2");
  await remote(page, (harness) => harness.remote(harness.text().length, " zz |"));
  expect(await field(page)).toBe("1,1 open zz");
  await page.keyboard.press("End");
  await page.keyboard.type("new");
  expect(await text(page)).toBe(short.replace("| c |", "| c | zznew |"));
  expect(await errors(page)).toEqual([]);
});

test("text without a key replaces the content once: words of a phone, dictated or inserted by a program", async () => {
  const page = await open(small);
  await cell(page, 1, 0).click();
  await page.evaluate(() => document.execCommand("insertText", false, "Hello"));
  await page.evaluate(() => document.execCommand("insertText", false, " world"));
  expect(await text(page)).toBe(small.replace("one", "Hello world"));
});

test("Backspace and Delete end where the text of a cell ends, and leave everything around it", async () => {
  const page = await open(small);
  for (const [keys, left] of [
    [["F2", "Home", "Backspace", "Control+Backspace"], "one"],
    [["F2", "End", "Delete", "Control+Delete"], "one"],
    [["F2", "Backspace", "Backspace", "Backspace", "Backspace", "Delete"], ""],
    [["x", "Backspace", "Backspace", "Delete"], ""],
    [["Delete", "F2", "Backspace", "Delete"], ""],
  ] as const) {
    await page.evaluate((doc) => window.sharedEditorHarness.load(doc), small);
    await cell(page, 1, 0).click();
    for (const key of keys) await page.keyboard.press(key);
    const now = (await text(page)).replace(/\| +\|/, "||");
    expect({ keys, now }).toEqual({ keys, now: left ? small : small.replace("| one |", "||") });
  }
});

test("fast typing with Tab and Enter loses no letter", async () => {
  const page = await open(small);
  await cell(page, 1, 0).click();
  for (const key of ["a", "b", "Tab", "c", "d", "Tab", "e", "f", "Enter", "g", "Shift+Tab", "h", "i", "Shift+Tab", "j"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(30);
  }
  expect((await rowsOf(page)).slice(1)).toEqual([
    ["ab", "cd", "ef"],
    ["j", "hi", "g"],
  ]);
});

test("a reader and a loading note open nothing, and no letter lands in a cell that nobody chose", async () => {
  const page = await open(small);
  await page.evaluate(() => window.sharedEditorHarness.readOnly(true));
  await cell(page, 1, 1).click();
  await page.keyboard.type("early");
  expect(await text(page)).toBe(small);
  expect(await page.locator(".k2b-ste-field[data-state]").count()).toBe(0);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement).blur();
    window.sharedEditorHarness.readOnly(false);
  });
  await page.keyboard.type("late");
  expect(await text(page)).toBe(small);
  expect(await page.locator(".k2b-ste-field[data-state]").count()).toBe(0);
  // A person who loses the right to write sees the frame of the cell, and not the one of the field beside it.
  await cell(page, 1, 1).click();
  const frame = () => page.locator(".k2b-ste-field").evaluate((field) => getComputedStyle(field).outlineStyle);
  await settled(page);
  expect(await frame()).toBe("solid");
  await page.evaluate(() => window.sharedEditorHarness.readOnly(true));
  await settled(page);
  expect(await frame()).toBe("none");
});

test("a click on something else closes an open cell, keeps its text and still does what was clicked", async () => {
  const page = await open(small);
  await page.evaluate(() => document.getElementById("after-editor")!.addEventListener("click", () => (document.title = "clicked")));
  await cell(page, 1, 0).dblclick();
  await page.keyboard.type("!");
  await page.locator("#after-editor").click();
  expect([await page.title(), await text(page)]).toEqual(["clicked", small.replace("one", "one!")]);
  await cell(page, 1, 0).dblclick();
  await page.keyboard.type("?");
  await page.locator(".k2b-ste-addRow").click();
  expect((await rowsOf(page)).length).toBe(4);
  expect((await rowsOf(page))[1]![0]).toBe("one!?");
  expect(await field(page)).toBe("3,0 chosen");
});

test("the field says column, row and content, and says them again after a move", async () => {
  const page = await open(small);
  await cell(page, 1, 0).click();
  const label = () => page.locator(".k2b-ste-field").getAttribute("aria-label");
  expect(await label()).toEndWith(": one");
  await page.keyboard.press("ArrowRight");
  expect(await label()).toEndWith(": two");
  expect(await page.locator(".k2b-ste-announcement").textContent()).toBe(await label());
  expect(await page.locator(".k2b-ste-table > table").getAttribute("role")).toBe("grid");
  expect(await page.locator("[aria-selected='true']").count()).toBe(1);
});

const grid = table([
  ["A", "B"],
  ["1", "2"],
]);
const beside: [name: string, before: string, caret: string, keys: string[], after: string][] = [
  ["below, at the end", `${grid}\n`, `${grid}\n`, ["text"], `${grid}\n\ntext`],
  ["below, before a chart", `${grid}\n\n:::chart\ny: B\n:::\n`, `${grid}\n`, ["text"], `${grid}\n\ntext\n\n:::chart\ny: B\n:::\n`],
  ["below, before a line", `${grid}\n\n---\n`, `${grid}\n`, ["text"], `${grid}\n\ntext\n\n---\n`],
  ["between two tables", `${grid}\n\n${grid}`, `${grid}\n`, ["text"], `${grid}\n\ntext\n\n${grid}`],
  ["above, with a pipe", `\n${grid}`, "", ["a | b"], `a | b\n\n${grid}`],
  ["above, without one", `\n${grid}`, "", ["text"], `text\n${grid}`],
  ["Backspace on the empty line", `${grid}\n\ntext`, `${grid}\n\n`, ["Backspace"], `${grid}\n\ntext`],
  ["a hyphen that becomes a list", `${grid}\n`, `${grid}\n`, ["- item"], `${grid}\n\n- item`],
  ["below, a line with pipes", `${grid}\n\nEnd`, `${grid}\n`, ["| a | b |"], `${grid}\n\n| a | b |\n\nEnd`],
  ["between two tables, a line with pipes", `${grid}\n\n${grid}`, `${grid}\n`, ["| a | b |"], `${grid}\n\n| a | b |\n\n${grid}`],
];
test("text beside a table stays text, and what follows stays what it was", async () => {
  const page = await open();
  for (const [name, before, caret, keys, after] of beside) {
    await page.evaluate(
      ([before, caret]) => {
        window.sharedEditorHarness.load(before!);
        window.sharedEditorHarness.selection(caret!.length);
      },
      [before, caret],
    );
    for (const key of keys) {
      if (key === "Backspace") await page.keyboard.press(key);
      else await page.keyboard.type(key);
    }
    expect(`${name}\n${await text(page)}`).toBe(`${name}\n${after}`);
    // One undo takes the whole word back.
    await page.keyboard.press("Control+z");
    expect(`${name}\n${await text(page)}`).toBe(`${name}\n${before}`);
  }
  await page.evaluate((grid) => {
    window.sharedEditorHarness.load(`${grid}\n`);
    window.sharedEditorHarness.selection(grid.length + 1);
    const data = new DataTransfer();
    data.setData("text/plain", "one\ntwo");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, grid);
  expect(await text(page)).toBe(`${grid}\n\none\ntwo`);
});

/** Seeded, so a red run can be repeated with its number. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
for (const seed of [1, 2, 3, 4])
  test(`random clicks, keys, undo and changes of another person: seed ${seed}`, async () => {
    const page = await open(small);
    const next = random(seed);
    const pick = <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]!;
    // What a person expects: the content, the chosen cell, and what they write there.
    let rows = [
      ["A", "B", "C"],
      ["one", "two", "three"],
      ["four", "five", "six"],
    ];
    let at = { r: 1, c: 0 };
    let state: "chosen" | "over" | "open" = "chosen";
    let began = "";
    const past: string[][][] = [];
    let grouped = false;
    let undoable = true;
    const change = (value: string) => {
      if (!grouped) past.push(structuredClone(rows));
      grouped = true;
      rows[at.r]![at.c] = value;
    };
    const go = (r: number, c: number) => {
      state = "chosen";
      grouped = false;
      at = { r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(2, c)) };
    };
    await cell(page, 1, 0).click();
    const log: string[] = [];
    for (let step = 0; step < 60; step++) {
      const action = pick([
        "click",
        "type",
        "type",
        "type",
        "Enter",
        "Tab",
        "Shift+Tab",
        "ArrowDown",
        "ArrowRight",
        "ArrowLeft",
        "Escape",
        "Delete",
        "Backspace",
        "undo",
        "row",
        "structure",
        "menu",
      ]);
      log.push(action);
      if (action === "click") {
        const [r, c] = [Math.floor(next() * rows.length), Math.floor(next() * 3)];
        log.push(`${r},${c}`);
        const again = state === "chosen" && at.r === r && at.c === c;
        if (state !== "chosen" && at.r === r && at.c === c) continue;
        await cell(page, r, c).click({ position: { x: 40, y: 8 } });
        go(r, c);
        if (again) {
          state = "open";
          began = rows[r]![c]!;
          await page.keyboard.press("End");
        }
      } else if (action === "type") {
        const letter = pick([..."abc"]);
        await page.keyboard.type(letter);
        if (state === "chosen") {
          began = rows[at.r]![at.c]!;
          state = "over";
          change(letter);
        } else change(rows[at.r]![at.c]! + letter);
      } else if (action === "row") {
        // Another person adds a row above.
        const above = Math.floor(next() * at.r);
        await page.evaluate((at) => window.sharedEditorHarness.remoteStructure("insertRow", at), above);
        for (const grid of [rows, ...past]) grid.splice(Math.min(grid.length, above + 1), 0, ["", "", ""]);
        if (at.r > above) at.r++;
      } else if (action === "menu") {
        // A menu takes the focus and gives it back. The cell stays as it was, and the next letters go into it.
        await page.evaluate(() => {
          const field = document.activeElement as HTMLElement;
          const menu = document.body.appendChild(document.createElement("div"));
          menu.setAttribute("role", "menu");
          menu.tabIndex = -1;
          menu.focus();
          return new Promise<void>((resolve) =>
            setTimeout(() => {
              field.focus();
              menu.remove();
              resolve();
            }),
          );
        });
      } else if (action === "structure") {
        // Another person moves or deletes rows and columns, as the server writes it.
        const kind = pick(["moveRow", "moveRow", "moveColumn", "moveColumn", "deleteRow"] as const);
        const count = kind === "moveColumn" ? 3 : rows.length;
        const least = kind === "moveColumn" ? 0 : 1;
        const a = least + Math.floor(next() * (count - least - 1));
        const [from, to] = next() < 0.5 ? [a, a + 1] : [a + 1, a];
        // Without undo steps from before: they would lead back into another table. A row is only deleted beside the cell.
        if (count - least < 2 || (kind === "deleteRow" && (from === at.r || rows.length < 4))) continue;
        log.push(`${kind} ${from} ${to}`);
        await page.evaluate(([kind, from, to]) => window.sharedEditorHarness.remoteStructure(kind, from, to), [kind, from, to] as const);
        past.length = 0;
        undoable = false;
        if (kind === "deleteRow") {
          rows.splice(from, 1);
          if (at.r > from) at.r--;
        } else if (kind === "moveRow") {
          rows.splice(to, 0, ...rows.splice(from, 1));
          if (at.r === from) at.r = to;
          else if (at.r === to) at.r = from;
        } else {
          for (const row of rows) row.splice(to, 0, ...row.splice(from, 1));
          if (at.c === from) at.c = to;
          else if (at.c === to) at.c = from;
        }
      } else if (action === "undo") {
        if (!undoable) continue;
        await page.keyboard.press("Control+z");
        const before = past.pop();
        const opened = state === "open";
        if (!opened) state = "chosen";
        grouped = false;
        if (!before) continue;
        const changed = rows.flatMap((row, r) => row.flatMap((value, c) => (value === before[r]?.[c] ? [] : [{ r, c }])));
        rows = before;
        if (opened && changed[0] && (changed[0].r !== at.r || changed[0].c !== at.c)) state = "chosen";
        else if (opened) began = rows[at.r]![at.c]!;
        // Without its row, the choice goes to the row above.
        if (changed[0]) at = { r: Math.min(changed[0].r, rows.length - 1), c: changed[0].c };
        else
          at = await page.evaluate(() => {
            const { activeR, activeC } = document.querySelector<HTMLElement>(".k2b-ste-table")!.dataset;
            return { r: Number(activeR), c: Number(activeC) };
          });
      } else {
        if (action === "ArrowDown" && at.r === rows.length - 1 && state !== "open") continue;
        await page.keyboard.press(action);
        const { r, c } = at;
        if (action === "Enter") {
          if (state === "chosen") {
            state = "open";
            began = rows[r]![c]!;
          } else go(r + 1, c);
        } else if (action === "Escape") {
          if (state === "chosen") {
            expect(await field(page)).toBe("cm-content");
            await cell(page, r, c).click();
          } else {
            if (grouped) change(began);
            go(r, c);
          }
        } else if (action === "Tab" || action === "Shift+Tab") {
          const to = r * 3 + c + (action === "Tab" ? 1 : -1);
          if (to === rows.length * 3) {
            past.push(structuredClone(rows));
            rows.push(["", "", ""]);
          }
          go(Math.floor(Math.max(0, to) / 3), Math.max(0, to) % 3);
        } else if (action === "Delete" || action === "Backspace") {
          if (state === "chosen") {
            if (rows[r]![c]) change("");
            grouped = false;
          } else if (action === "Backspace" && rows[r]![c]) change(rows[r]![c]!.slice(0, -1));
        } else if (state !== "open")
          go(r + Number(action === "ArrowDown"), c + Number(action === "ArrowRight") - Number(action === "ArrowLeft"));
        else {
          // The caret moves in the text; the letters of this run always go to its end.
          await page.keyboard.press("End");
        }
      }
      const shown = (await field(page)).split(" ");
      expect({ log: log.join(" "), rows: await rowsOf(page), at: shown[0], state: shown[1] }).toEqual({
        log: log.join(" "),
        rows,
        at: `${at.r},${at.c}`,
        state,
      });
      if (state !== "chosen") expect(shown.slice(2).join(" ")).toBe(rows[at.r]![at.c]!);
      const doc = await text(page);
      expect({ log: log.join(" "), around: doc.replace(/\|[^]*\|/, "|") }).toEqual({ log: log.join(" "), around: "Before\n\n|\n\nAfter" });
    }
  }, 30000);
