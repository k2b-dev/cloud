/**
 * A formula while a person writes it: the cells that it uses in color, addresses added by pointing at cells, and the
 * suggestions. Each case of a click stands at the head of `table-formula.ts`; here they run in the editor of a note.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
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

const table = (rows: string[][]) =>
  [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.map((cell) => cell || " ").join(" | ")} |`).join("\n");
const costs = [
  ["Item", "Amount", "Price", "Total"],
  ["Booth", "24", "165", "3960"],
  ["Wood", "18", "32", "576"],
  ["Carpet", "6", "18", ""],
  ["Light", "4", "79", "=B5*C5"],
];
const note = `# Fair\n\n${table(costs)}\n\nBetween\n\n${table([
  ["Task", "Owner"],
  ["Plan", "Ann"],
])}\n\nAfter`;

const desktop: BrowserContextOptions = { viewport: { width: 1440, height: 900 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true };
const open = async (doc = note, options = desktop, locale = "en") => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = pageErrors(page);
  const url = new URL(server.url.href);
  url.searchParams.set("doc", doc);
  url.searchParams.set("locale", locale);
  await page.goto(url.href);
  await page.waitForFunction(() => window.noteHarness?.ready());
  // The grips get their letters from the part that loads later.
  await page.waitForFunction(
    () => [...document.querySelectorAll(".k2b-ste-line")].length === document.querySelectorAll(".k2b-ste-table").length,
  );
  await page.evaluate(() => window.noteHarness.settle());
  return {
    page,
    async [Symbol.asyncDispose]() {
      await context.close();
      expect(errors).toEqual([]);
    },
  };
};
const cell = (page: Page, address: string, table = 0) =>
  page
    .locator(".k2b-ste-table")
    .nth(table)
    .locator(`.k2b-ste-cell[data-r="${Number(address.slice(1)) - 1}"][data-c="${address.charCodeAt(0) - 65}"]`);
const text = (page: Page) => page.evaluate(() => window.noteHarness.text());
const settle = async (page: Page) => {
  await page.evaluate(() => window.noteHarness.settle());
  await settled(page);
};
/** The address in the line, the state and text of the field, and what the line shows. */
const state = (page: Page) =>
  page.evaluate(() => {
    const field = document.querySelector<HTMLElement>(".k2b-ste-field[data-state]");
    if (!field) return "none";
    const line = field.closest(".k2b-ste-block")!.querySelector(".k2b-ste-line")!;
    const shown = line.querySelector(".k2b-ste-line-input")!.textContent;
    const written = field.textContent;
    return `${line.querySelector(".k2b-ste-line-address")!.textContent} ${field.dataset.state === "chosen" ? "chosen" : "open"} ${shown === written || field.dataset.state === "chosen" ? shown : `${written} but ${shown}`}`.trim();
  });
const shows = async (page: Page, expected: string) => {
  for (let wait = 0; wait < 80 && (await state(page)) !== expected; wait++) await page.waitForTimeout(25);
  expect(await state(page)).toBe(expected);
};
const center = async (page: Page, address: string) => {
  await settled(page);
  const box = (await cell(page, address).boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};
/** The words in color, the frames as addresses, and whether the letters show. */
const colors = (page: Page) =>
  page.evaluate(() => {
    const words = (selector: string) =>
      [1, 2, 3, 4, 5, 6].flatMap((color) =>
        [...(CSS.highlights.get(`k2b-ste-reference-${color}`) ?? [])]
          .filter((range) => (range as Range).startContainer.parentElement?.matches(selector))
          .map((range) => `${color} ${range}`),
      );
    const wrap = document.querySelector(".k2b-ste-table")!;
    const cells = [...wrap.querySelectorAll<HTMLElement>("th, td")];
    const frames = [...wrap.querySelectorAll<HTMLElement>(".k2b-ste-references > div")].map((frame) => {
      const box = frame.getBoundingClientRect();
      // Each frame begins on the line before its first cell.
      const inside = cells
        .filter((cell) => {
          const at = cell.getBoundingClientRect();
          return at.left > box.left - 1.5 && at.right < box.right + 1.5 && at.top > box.top - 1.5 && at.bottom < box.bottom + 1.5;
        })
        .map((cell) => cell.querySelector<HTMLElement>(".k2b-ste-cell")!.dataset)
        .map(({ r, c }) => String.fromCharCode(65 + Number(c)) + (Number(r) + 1));
      return `${frame.dataset.color} ${inside[0]}${inside.length > 1 ? `:${inside.at(-1)}` : ""}${frame.hasAttribute("data-quiet") ? " quiet" : ""}`;
    });
    return { cell: words(".k2b-ste-field"), line: words(".k2b-ste-line-input"), frames, letters: wrap.hasAttribute("data-addresses") };
  });
const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");

/** Opens a formula in B4 and types there, in the cell or in the line above. */
const write = async (page: Page, where: "cell" | "line", formula: string, at = "B4") => {
  await cell(page, at).click();
  if (where === "line") await page.locator(".k2b-ste-line-input").first().click();
  if (where === "line") await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(formula);
  await shows(page, `${at} open ${formula}`);
};

for (const where of ["cell", "line"] as const) {
  test(`pointing at cells writes their addresses at the caret, in the ${where}`, async () => {
    await using opened = await open();
    const { page } = opened;
    await write(page, where, "=");
    await cell(page, "C2").click();
    await shows(page, "B4 open =C2");
    // The next click replaces the address, and a drag makes a range of it.
    await cell(page, "D3").click();
    await shows(page, "B4 open =D3");
    await page.keyboard.type("+SUM(");
    await page.mouse.move(...(await center(page, "C2")));
    await page.mouse.down();
    await page.mouse.move(...(await center(page, "D4")), { steps: 4 });
    await shows(page, "B4 open =D3+SUM(C2:D4");
    await page.mouse.move(...(await center(page, "C2")), { steps: 4 });
    await shows(page, "B4 open =D3+SUM(C2");
    await page.mouse.move(...(await center(page, "C5")), { steps: 4 });
    await page.mouse.up();
    await shows(page, "B4 open =D3+SUM(C2:C5");
    // The head of a column is the whole column: its title, and its letter.
    await cell(page, "C1").click();
    await shows(page, "B4 open =D3+SUM(C:C");
    await page.locator('.k2b-ste-columnMenu[data-c="3"]').first().click();
    await shows(page, "B4 open =D3+SUM(D:D");
    expect(await page.getByRole("menu").count()).toBe(0);
    // Typing goes on at the caret, where it was all the time.
    await page.keyboard.type(")*2");
    await shows(page, "B4 open =D3+SUM(D:D)*2");
    expect(await page.evaluate(() => document.activeElement?.className)).toBe(where === "cell" ? "k2b-ste-field" : "k2b-ste-line-input");
    await page.keyboard.press("Enter");
    await shows(page, "B5 chosen 4");
    expect(await text(page)).toContain("| Carpet | =D3+SUM(D:D)*2 |");
  });

  test(`a click where no address fits closes the formula and chooses the cell, in the ${where}`, async () => {
    await using opened = await open();
    const { page } = opened;
    for (const formula of ["=5", "=Pri", "=C2", "=(C2)", '="a', "=`Pri", "text"]) {
      await write(page, where, formula);
      await cell(page, "D3").click();
      await shows(page, "D3 chosen 576");
      expect(await text(page)).toContain(`| Carpet | ${formula} |`);
    }
    // Once the caret moved, the address is not the one just added any more.
    await write(page, where, "=");
    await cell(page, "C2").click();
    await shows(page, "B4 open =C2");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowRight");
    await cell(page, "D3").click();
    await shows(page, "D3 chosen 576");
    expect(await text(page)).toContain("| Carpet | =C2 |");
    // At a place in front of a finished word, the two would grow together.
    await write(page, where, "=C2");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await cell(page, "D3").click();
    await shows(page, "D3 chosen 576");
  });

  test(`one undo takes back one address, in the ${where}`, async () => {
    await using opened = await open();
    const { page } = opened;
    await write(page, where, "=");
    await cell(page, "C2").click();
    await cell(page, "C3").click();
    await page.keyboard.type("+1+");
    await page.mouse.move(...(await center(page, "C2")));
    await page.mouse.down();
    await page.mouse.move(...(await center(page, "D3")), { steps: 5 });
    await page.mouse.up();
    await shows(page, "B4 open =C3+1+C2:D3");
    for (const formula of ["=C3+1+", "=C3", "="]) {
      await undo(page);
      await shows(page, `B4 open ${formula}`);
    }
    // The place is free again.
    await cell(page, "D2").click();
    await shows(page, "B4 open =D2");
    await undo(page);
    await shows(page, "B4 open =");
    await undo(page);
    await shows(page, "B4 open 6");
    expect(await text(page)).toBe(note);
  });
}

test("the addresses of a formula and their cells share a color", async () => {
  await using opened = await open();
  const { page } = opened;
  await write(page, "cell", "=C2+Price+SUM(D:D)+C2+Z9");
  const words = ["1 C2", "1 C2", "2 Price", "3 D:D"];
  await settle(page);
  // The name of a column is its cell in this row, and an address outside of the table has neither color nor frame.
  expect(await colors(page)).toEqual({ cell: words, line: words, frames: ["1 C2", "2 C4", "3 D2:D5"], letters: true });
  await page.keyboard.press("Escape");
  await settle(page);
  expect(await colors(page)).toEqual({ cell: [], line: [], frames: [], letters: false });
  // A chosen cell with a formula shows the same, more quietly.
  await cell(page, "D5").click();
  await settle(page);
  expect(await colors(page)).toEqual({ cell: [], line: ["1 B5", "2 C5"], frames: ["1 B5 quiet", "2 C5 quiet"], letters: true });
  const letters = await page.evaluate(() =>
    [...document.querySelectorAll(".k2b-ste-table")[0]!.querySelectorAll(".k2b-ste-columnMenu, .k2b-ste-rowMenu")].map(
      (grip) => getComputedStyle(grip).visibility,
    ),
  );
  expect(new Set(letters)).toEqual(new Set(["visible"]));
  await cell(page, "A2").click();
  await settle(page);
  expect((await colors(page)).letters).toBe(false);
});

test("a title wins over an address, and a click on that cell still names the cell", async () => {
  const rows = [
    ["Item", "C2", "E"],
    ["Booth", "24", "165"],
    ["Wood", "18", ""],
  ];
  await using opened = await open(`${table(rows)}\n\nAfter`);
  const { page } = opened;
  await write(page, "cell", "=C2+E", "C3");
  await settle(page);
  expect((await colors(page)).frames).toEqual(["1 B3", "2 C3"]);
  await page.keyboard.type("+");
  await cell(page, "C2").click();
  await shows(page, "C3 open =C2+E+$C$2");
  await settle(page);
  expect((await colors(page)).frames).toEqual(["1 B3", "2 C3", "3 C2"]);
});

test("a click on a tag adds its cell and does not open the tag", async () => {
  await using opened = await open(note.replace("Booth", "#booth"));
  const { page } = opened;
  await write(page, "cell", "=");
  const before = page.url();
  const tag = page.locator(".k2b-ste-table a").first();
  expect(await tag.textContent()).toContain("booth");
  await tag.click();
  await shows(page, "B4 open =A2");
  await page.keyboard.type("&1");
  await shows(page, "B4 open =A2&1");
  expect(page.url()).toBe(before);
});

test("a click into another table closes the formula and chooses there", async () => {
  await using opened = await open();
  const { page } = opened;
  await write(page, "cell", "=");
  // The suggestions lie over the text below the table.
  await suggests(page, ["SUM(B2:B3)"]);
  await page.keyboard.press("Escape");
  await cell(page, "B2", 1).click();
  await shows(page, "B2 chosen Ann");
  expect(await text(page)).toContain("| Carpet | = |");
});

test("arrow keys move the caret, and with Alt they choose cells for the formula", async () => {
  await using opened = await open();
  const { page } = opened;
  await write(page, "cell", "=12");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("C2+");
  await shows(page, "B4 open =C2+12");
  await page.keyboard.press("End");
  // No address fits behind a number, and no row moves.
  await page.keyboard.press("Alt+ArrowUp");
  await shows(page, "B4 open =C2+12");
  await page.keyboard.type("+");
  await page.keyboard.press("Alt+ArrowUp");
  await shows(page, "B4 open =C2+12+B3");
  const spoken = () => page.evaluate(() => document.querySelector(".k2b-ste-field[data-state] + .k2b-ste-announcement")!.textContent);
  expect(await spoken()).toBe("B3, Amount");
  await page.keyboard.press("Alt+ArrowRight");
  await shows(page, "B4 open =C2+12+C3");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await page.keyboard.press("Alt+Shift+ArrowRight");
  await shows(page, "B4 open =C2+12+C3:D4");
  expect(await spoken()).toBe("C3:D4, Price, Total");
  await undo(page);
  await shows(page, "B4 open =C2+12+");
});

test("a second person moves, deletes and edits while a formula is open", async () => {
  await using opened = await open();
  const { page } = opened;
  await write(page, "cell", "=");
  await cell(page, "C3").click();
  await shows(page, "B4 open =C3");
  await page.evaluate(() => window.noteHarness.peerTable("rowBelow", 0, 1));
  await shows(page, "B5 open =C4");
  // It is still the address just added.
  await cell(page, "D2").click();
  await shows(page, "B5 open =D2");
  await page.keyboard.type("+");
  await cell(page, "C4").click();
  await shows(page, "B5 open =D2+C4");
  await page.evaluate(() => window.noteHarness.peerReplace("=D2+", "=7+D2+"));
  await shows(page, "B5 open =7+D2+C4");
  await cell(page, "D4").click();
  await shows(page, "B5 open =7+D2+D4");
  await page.evaluate(() => window.noteHarness.peerTable("deleteCol", 3, 0));
  await shows(page, "B5 open =7+#REF!+#REF!");
  await page.keyboard.type("+1");
  await shows(page, "B5 open =7+#REF!+#REF!+1");
  await page.waitForFunction(() => window.noteHarness.peerText() === window.noteHarness.text());
});

test.skipIf(browserName !== "chromium")("a click in the middle of a word of an input method keeps the word", async () => {
  await using opened = await open();
  const { page } = opened;
  const typing = await page.context().newCDPSession(page);
  for (const where of ["cell", "line"] as const) {
    await write(page, where, "=");
    await typing.send("Input.imeSetComposition", { text: "Pri", selectionStart: 3, selectionEnd: 3 });
    await cell(page, "D3").click();
    await shows(page, "D3 chosen 576");
    expect(await text(page)).toContain("| Carpet | =Pri |");
    await write(page, where, "=1");
    await typing.send("Input.imeSetComposition", { text: "+", selectionStart: 1, selectionEnd: 1 });
    await cell(page, "D3").click();
    await shows(page, "B4 open =1+D3");
    await page.keyboard.type("*2");
    await shows(page, "B4 open =1+D3*2");
    await page.keyboard.press("Enter");
  }
});

test("a tap on a phone adds an address and keeps the focus", async () => {
  await using opened = await open(note, phone);
  const { page } = opened;
  for (const where of ["cell", "line"] as const) {
    await cell(page, "B4").tap();
    if (where === "line") await page.locator(".k2b-ste-line-input").first().tap();
    if (where === "line") await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("=");
    const leaves = await page.evaluateHandle(() => {
      const seen: string[] = [];
      document.addEventListener("focusout", ({ target }) => void seen.push((target as Element).className));
      return seen;
    });
    await cell(page, "A2").tap();
    await shows(page, "B4 open =A2");
    await cell(page, "B3").tap();
    await shows(page, "B4 open =B3");
    // Touching a column never takes its letter away.
    await settle(page);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.k2b-ste-columnMenu[data-c="1"]')!).visibility)).toBe(
      "visible",
    );
    expect(await leaves.jsonValue()).toEqual([]);
    await page.keyboard.press("Enter");
  }
});

/** Every block, cell and button of the page, except for the grips and the field, which lie above it. */
const places = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".cm-scroller")!;
    const parts = [
      ...document.querySelectorAll(".cm-content > *, .k2b-ste-table :is(table, tr, th, td, .k2b-ste-cell), .k2b-ste-table-add button"),
    ];
    return [
      scroller.scrollHeight,
      scroller.scrollTop,
      ...[...document.querySelectorAll(".k2b-ste-table")].map((wrap) => [wrap.scrollWidth, wrap.scrollHeight, wrap.scrollLeft].join()),
      ...parts.map((part) => {
        const { left, top, width, height } = part.getBoundingClientRect();
        return `${part.tagName} ${[left, top, width, height].map((at) => Math.round(at * 100) / 100).join()}`;
      }),
    ];
  });
const wide = [
  Array.from({ length: 14 }, (_, index) => `Column ${index + 1}`),
  Array.from({ length: 14 }, (_, index) => (index === 2 ? "=A2+B2" : String(index))),
];
for (const [name, doc] of [
  ["the first block of a note", `${table([...costs, ["Sum", "=B2+B3", "", ""]])}\n\nAfter`],
  ["right below a title", `# Fair\n${table([...costs, ["Sum", "=B2+B3", "", ""]])}\n\nAfter`],
  ["wider than the page", `Before\n\n${table(wide)}\n\nAfter`],
] as const)
  for (const [device, options] of [
    ["1440", desktop],
    ["390", phone],
  ] as const)
    test(`letters, numbers and frames move nothing: a table that is ${name}, ${device} px`, async () => {
      await using opened = await open(doc, options);
      const { page } = opened;
      const formula = name === "wider than the page" ? "C2" : "B6";
      // The widths are held as soon as a cell is chosen, so that is where the comparison begins.
      await cell(page, "A2").click();
      await settle(page);
      const before = await places(page);
      await cell(page, formula).click();
      await shows(page, `${formula} chosen ${formula === "C2" ? "=A2+B2" : "=B2+B3"}`);
      await settle(page);
      expect((await colors(page)).letters).toBe(true);
      expect(await places(page)).toEqual(before);
      await page.keyboard.press("Enter");
      await settle(page);
      expect((await colors(page)).frames.length).toBe(2);
      expect(await places(page)).toEqual(before);
      // The letters stand where the grips stood: inside of what the table shows.
      const outside = await page.evaluate(() => {
        const wrap = document.querySelector(".k2b-ste-table")!.getBoundingClientRect();
        return [...document.querySelectorAll(".k2b-ste-table")[0]!.querySelectorAll(".k2b-ste-rowMenu, .k2b-ste-columnMenu")].filter(
          (grip) => {
            const { left, top } = grip.getBoundingClientRect();
            return left < wrap.left - 1.5 || top < wrap.top;
          },
        ).length;
      });
      expect(outside).toBe(0);
      await page.keyboard.press("Escape");
    });

const list = (page: Page) => page.locator(".cm-tooltip-autocomplete");
const labels = (page: Page) => list(page).locator("[role=option] .cm-completionLabel").allTextContents();
const suggests = async (page: Page, expected: string[]) => {
  for (let wait = 0; wait < 80; wait++) {
    const now = (await list(page).count()) ? await labels(page) : [];
    if (expected.every((label, index) => now[index] === label)) return;
    await page.waitForTimeout(25);
  }
  expect((await labels(page)).slice(0, expected.length)).toEqual(expected);
};

test("suggestions offer functions, columns and addresses where they fit", async () => {
  await using opened = await open();
  const { page } = opened;
  await write(page, "cell", "=");
  await suggests(page, ["SUM(B2:B3)", "B3", "Item", "Amount", "Price", "Total", "SUM", "AVG"]);
  await expect(list(page).locator(".cm-formula-heading").allTextContents()).resolves.toEqual([
    "Suggestion",
    "Columns",
    "Often used",
    "All functions",
  ]);
  // Nothing is chosen before the person looks at the list, so Enter keeps what they typed.
  expect(await list(page).locator("[aria-selected]").count()).toBe(0);
  await page.keyboard.type("su");
  await suggests(page, ["SUM", "SUMIF", "SUMIFS", "SUBSTRING"]);
  expect(await list(page).locator("[aria-selected]").textContent()).toContain("sum of column");
  await page.waitForTimeout(120);
  await page.keyboard.press("Enter");
  await shows(page, "B4 open =SUM(Column)");
  // The place of the argument is selected, so a click fills it, and the parenthesis is there already.
  await cell(page, "C1").click();
  await shows(page, "B4 open =SUM(C:C)");
  await page.keyboard.type(")*Pr");
  await suggests(page, ["Price", "PRODUCT", "PROGRESS"]);
  await shows(page, "B4 open =SUM(C:C)*Pr");
  await page.waitForTimeout(120);
  await page.keyboard.press("Tab");
  await shows(page, "B4 open =SUM(C:C)*Price");
  await page.keyboard.type("+ROUND(C");
  await suggests(page, ["Price"]);
  // `C` is a column already, so Enter takes the formula as it is.
  expect(await list(page).locator("[aria-selected]").count()).toBe(0);
  // None inside of a text or behind a number.
  await page.keyboard.type(', "am');
  await page.waitForTimeout(200);
  expect(await list(page).count()).toBe(0);
});

const late = table([costs[0]!, ...Array.from({ length: 30 }, (_, index) => [`Row ${index + 1}`, "1", "2", "3"])]);
for (const [device, options] of [
  ["1440", desktop],
  ["390", phone],
] as const)
  for (const where of ["cell", "line"] as const)
    test(`suggestions stay in the window and beside the cell, in the ${where}, ${device} px`, async () => {
      await using opened = await open(late, options);
      const { page } = opened;
      const check = async (height = options.viewport!.height) => {
        await list(page).waitFor();
        await settle(page);
        const [box, field] = [(await list(page).boundingBox())!, (await page.locator(".k2b-ste-field[data-state]").boundingBox())!];
        const apart =
          box.y >= field.y + field.height ||
          box.y + box.height <= field.y ||
          box.x >= field.x + field.width ||
          box.x + box.width <= field.x;
        expect({
          apart,
          inside: box.x >= 0 && box.y >= 0 && box.x + box.width <= options.viewport!.width && box.y + box.height <= height,
        }).toEqual({
          apart: true,
          inside: true,
        });
        expect(box.height).toBeGreaterThan(90);
      };
      for (const at of ["B2", "D3", "B31", "D31"]) {
        await cell(page, at).scrollIntoViewIfNeeded();
        await write(page, where, "=", at);
        await check();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
      }
      if (device !== "390") return;
      // The keyboard of a phone covers the lower part of the window and tells only the visible part.
      await page.evaluate(() => {
        const visible = window.visualViewport!;
        Object.defineProperty(visible, "height", { configurable: true, value: 500 });
        visible.dispatchEvent(new Event("resize"));
      });
      await cell(page, "B12").evaluate((element) => element.scrollIntoView({ block: "center" }));
      await write(page, where, "=", "B12");
      await check(500);
    });
