import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { paintedContrast } from "../../test/painted-contrast";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-signs.client";
import type { SignsScene } from "../../test/v2-table-signs.fixture";

// A column can lead its words with a small sign (`Column icon`), and every word of the column starts on one line, with a
// sign or without (#7573). Measured on the server's picture and on the live table.

const fonts = Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir);
const icons = readFileSync(fonts, "utf8").replace(
  /src:[^}]*?format\("truetype"\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "../fonts/tabler-icons.woff2")).toString("base64")}) format("woff2")`,
);
const css = `${icons}${shippedV2Css(readFileSync(join(import.meta.dir, "v2.css"), "utf8"))}`;
const root = mkdtempSync(join(tmpdir(), "table-signs-"));
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-table-signs.server").render;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-signs.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-signs.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

type Options = { width?: number; theme?: "light" | "dark" };

type Drawn = Awaited<ReturnType<typeof columns>>;

const withPage = async (scene: SignsScene, options: Options, run: (page: Page, server: Drawn | undefined) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: options.width ?? 1440, height: 700 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    const sent = render(scene);
    await page.setContent(
      `<!doctype html><html lang="en" class="${options.theme ?? "light"}"><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}*{transition:none!important}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__signsSnapshot=${JSON.stringify(sent.snapshot)}</script></body></html>`,
    );
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    const server = options.width && options.width < 500 ? undefined : await columns(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__signsReady === true);
    await settled(page);
    await run(page, server);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Cell = { row: string; sign: number | null; signWidth: number | null; word: number | null; text: string };
type Head = { head: number; cells: Cell[] };

/** For each column: where its head's words start, and where each cell's sign and words start, rounded to 0.01 px. */
const columns = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value * 100) / 100;
    const start = (element: Element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest(".k2-cell-sign, .k2-sr")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getClientRects()[0];
        if (box) return round(box.left);
      }
      return null;
    };
    const table = document.querySelector("table.k2-table")!;
    const heads = [...table.querySelectorAll("thead > tr > *")];
    const out: Record<string, Head> = {};
    heads.forEach((head, index) => {
      const title = head.textContent?.trim();
      if (!title || head.hasAttribute("data-select")) return;
      const cells = [...table.querySelectorAll("tbody > tr:not(.k2-virtual-gap, [data-more])")].flatMap((row) => {
        const cell = row.children[index];
        if (!cell) return [];
        return [...cell.querySelectorAll(":scope > .k2-cell-line, :scope > .k2-cell-lead > .k2-cell-lines > .k2-cell-line")].map((line) => {
          const sign = line.querySelector(":scope > .k2-cell-sign")?.getBoundingClientRect();
          return {
            row: row.getAttribute("data-virtual-index") ?? String([...row.parentElement!.children].indexOf(row)),
            sign: sign ? round(sign.left) : null,
            signWidth: sign ? round(sign.width) : null,
            word: start(line),
            text: line.textContent?.trim() ?? "",
          };
        });
      });
      out[title] = { head: start(head) ?? 0, cells };
    });
    return out;
  });

const signed = ["Customer", "Way", "State", "Link", "Action", "Note", "Cut"];

/** Every word of the column starts 22 px after the head, and every sign stands 16 px wide on the head's line. */
const aligned = (column: Head, title: string) => {
  const words = column.cells.filter((cell) => cell.word !== null);
  expect(words.length, title).toBeGreaterThan(0);
  for (const cell of words) expect(Math.abs(cell.word! - column.head - 22), `${title} ${cell.row} ${cell.text}`).toBeLessThanOrEqual(0.5);
  for (const cell of column.cells.filter((cell) => cell.sign !== null)) {
    expect(Math.abs(cell.sign! - column.head), `${title} ${cell.row} sign`).toBeLessThanOrEqual(0.5);
    expect(cell.signWidth, `${title} ${cell.row} width`).toBe(16);
  }
};

test("all words of a column with signs start on one line, on the server and live", async () => {
  await withPage("payments", {}, async (page, server) => {
    const live = await columns(page);
    expect(live).toEqual(server!);
    for (const title of signed) aligned(live[title]!, title);
    // a column without signs keeps no place
    for (const cell of live.Plain!.cells.filter((cell) => cell.word !== null))
      expect(Math.abs(cell.word! - live.Plain!.head), `Plain ${cell.row}`).toBeLessThanOrEqual(0.5);
    // the app's answer decides, and a cell without words shows none
    const signs = (title: string) => live[title]!.cells.map((cell) => cell.sign !== null);
    expect(signs("State")).toEqual([true, true, false, true, false]);
    expect(signs("Way")).toEqual([true, false, true, true, true]);
    // the end column's words end on one line, and the sign goes with its word
    const [first] = live.Amount!.cells;
    expect(Math.abs(first!.word! - first!.sign! - 22)).toBeLessThanOrEqual(0.5);
    expect(await page.locator(".k2-cell-sign > i:not([aria-hidden=true])").count()).toBe(0);
    expect(await page.locator("tbody tr").first().locator("td").nth(3).innerText()).toBe("Paid");
    // the drawing of a sign stays on the first line of its word
    const tops = await page
      .locator("tbody tr")
      .nth(1)
      .evaluate((row) =>
        [...row.querySelectorAll(".k2-cell-sign")].map((sign) => {
          const line = sign.parentElement!.getBoundingClientRect();
          return Math.round(sign.getBoundingClientRect().top - line.top);
        }),
      );
    expect(tops.every((top) => top === 2)).toBe(true);
  });
});

test("the sign belongs to the link or button of its word: its area, its hover and its ring", async () => {
  await withPage("payments", {}, async (page) => {
    const row = page.locator("tbody tr").first();
    for (const [column, control] of [
      [1, "a.k2-row-open"],
      [4, "a.k2-link"],
      [5, "button.k2-btn"],
    ] as const) {
      const cell = row.locator("td").nth(column);
      const sign = (await cell.locator(".k2-cell-sign").boundingBox())!;
      const target = cell.locator(control);
      const area = (await target.boundingBox())!;
      expect(area.x, control).toBeLessThanOrEqual(sign.x + 0.5);
      await page.mouse.move(sign.x + sign.width / 2, sign.y + sign.height / 2);
      await settled(page);
      expect(await target.evaluate((element) => element.matches(":hover")), control).toBe(true);
      await target.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await settled(page);
      const ring = await target.evaluate((element) => ({
        focused: element.matches(":focus-visible"),
        left: element.getBoundingClientRect().left,
        clip: element.closest(".k2-cell-line")!.getBoundingClientRect().left,
      }));
      if (ring.focused) expect(ring.left, control).toBeGreaterThanOrEqual(ring.clip - 0.5);
      // focused, neither the word nor the sign moves
      aligned((await columns(page))[column === 1 ? "Customer" : column === 4 ? "Link" : "Action"]!, control);
    }
  });
}, 20_000);

for (const theme of ["light", "dark"] as const)
  test(`${theme}: a sign is quiet, takes the tone of its word, and keeps 3:1 on every ground of a row`, async () => {
    await withPage("payments", { theme }, async (page) => {
      const colours = await page.locator("tbody tr").evaluateAll((rows) =>
        rows.map((row) => {
          const cell = row.children[3]!;
          const sign = cell.querySelector(".k2-cell-sign");
          const word = cell.querySelector(".k2-text") ?? cell.querySelector(".k2-cell-line")!;
          return [sign ? getComputedStyle(sign).color : null, getComputedStyle(word).color];
        }),
      );
      // Overdue and Due soon: the tone of the word; Paid: quiet, not the ink of the word
      expect(colours[1]![0]).toBe(colours[1]![1]);
      expect(colours[3]![0]).toBe(colours[3]![1]);
      expect(colours[0]![0]).not.toBe(colours[0]![1]);
      expect(colours[0]![0]).not.toBe(colours[1]![0]);
      // row 1 as it lies, row 2 chosen, row 4 the open one, then each of them under the pointer
      const measure = async (row: number) => {
        const at = `tbody tr:nth-child(${row})`;
        const cells = await page.locator(`${at} td`).count();
        const samples = [];
        for (let cell = 1; cell <= cells; cell += 1)
          if (await page.locator(`${at} td:nth-child(${cell}) .k2-cell-sign`).count())
            samples.push({
              name: `${row}/${cell}`,
              selector: `${at} td:nth-child(${cell}) .k2-cell-sign`,
              ground: `${at} td:nth-child(${cell})`,
            });
        for (const [name, ratio] of Object.entries(await paintedContrast(page, samples))) expect(ratio, name).toBeGreaterThanOrEqual(3);
      };
      for (const row of [1, 2, 4]) {
        await page.mouse.move(0, 699);
        await measure(row);
        await page.locator(`tbody tr:nth-child(${row}) td:nth-child(8)`).hover();
        await measure(row);
      }
    });
  }, 20_000);

test("a long list keeps the place before a row with a sign is in sight", async () => {
  await withPage("long", {}, async (page) => {
    const before = (await columns(page)).Way!;
    expect(before.cells.every((cell) => cell.sign === null)).toBe(true);
    aligned(before, "before");
    await page.locator(".k2-table-scroll").evaluate((scroller) => {
      scroller.scrollTop = 299 * 40 - 200;
      if (scroller.scrollTop === 0) scroller.parentElement!.scrollTop = 299 * 40 - 200;
    });
    await page.waitForFunction(() => document.querySelectorAll("tbody .k2-cell-sign").length === 1);
    await settled(page);
    const after = (await columns(page)).Way!;
    expect(after.head).toBe(before.head);
    aligned(after, "after");
  });
});

test("a row that loads holds its words' place", async () => {
  await withPage("loading", {}, async (page) => {
    const lines = await page.locator("tbody tr[data-loading] td:nth-child(2)").evaluateAll((cells) =>
      cells.map((cell) => {
        const head = cell.closest("table")!.querySelector("thead th:nth-child(2)")!;
        const style = getComputedStyle(head);
        return (
          cell.querySelector(".k2-skel")!.getBoundingClientRect().left - head.getBoundingClientRect().left - parseFloat(style.paddingLeft)
        );
      }),
    );
    expect(lines.length).toBeGreaterThan(0);
    for (const offset of lines) expect(Math.abs(offset - 22)).toBeLessThanOrEqual(1);
  });
});

test("in a tree the words of a level start on one line", async () => {
  await withPage("tree", {}, async (page) => {
    const { cells } = (await columns(page)).Customer!;
    expect(new Set(cells.map((cell) => cell.word)).size).toBe(1);
    expect(cells.filter((cell) => cell.sign === null)).toHaveLength(1);
  });
});

test("in the phone form a row without a sign has no gap", async () => {
  await withPage("payments", { width: 390 }, async (page) => {
    const rows = await page.locator(".k2-table-phone .k2-row").evaluateAll((all) =>
      all.map((row) => {
        const title = row.querySelector(".k2-row-title")!.getBoundingClientRect().left;
        const text = row.querySelector(".k2-row-l2 .k2-text")!;
        const node = [...text.childNodes].find((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())!;
        const range = document.createRange();
        range.selectNodeContents(node);
        const icon = text.querySelector(".k2-icon");
        return {
          offset: Math.round(range.getBoundingClientRect().left - title),
          sign: !!icon,
          toned: text.hasAttribute("data-tone"),
          colour: icon && getComputedStyle(icon).color === getComputedStyle(text).color,
        };
      }),
    );
    expect(rows.map((row) => row.sign)).toEqual([true, true, false, true, false]);
    for (const row of rows) expect(row.offset > 0).toBe(row.sign);
    // a toned word gives its sign the tone too
    for (const row of rows.filter((row) => row.toned)) expect(row.colour).toBe(true);
  });
});

/** Per column of the mixed table: the sign's colour, its distance from the cell's top, and the first word's place. */
const mixed = (page: Page) =>
  page.evaluate(() => {
    const table = document.querySelector("table.k2-table")!;
    const heads = [...table.querySelectorAll("thead th")];
    const out: Record<string, { sign: string | null; top: number | null; word: number | null; ink: string | null }> = {};
    heads.forEach((head, index) => {
      const cell = table.querySelector("tbody > tr")!.children[index]!;
      const sign = cell.querySelector(".k2-cell-sign");
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && !node.textContent?.trim()) node = walker.nextNode();
      const range = document.createRange();
      if (node) range.selectNodeContents(node);
      const start = head.getBoundingClientRect().left + parseFloat(getComputedStyle(head).paddingLeft);
      out[head.textContent!.trim()] = {
        sign: sign ? getComputedStyle(sign).color : null,
        top: sign ? Math.round((sign.getBoundingClientRect().top - cell.getBoundingClientRect().top) * 10) / 10 : null,
        word: node ? Math.round((range.getBoundingClientRect().left - start) * 10) / 10 : null,
        ink: node ? getComputedStyle(node.parentElement!).color : null,
      };
    });
    return out;
  });

test("a press on a word runs its own control, and words stay on the line beside two controls or other words", async () => {
  await withPage("mixed", { width: 4400 }, async (page) => {
    const cells = await mixed(page);
    for (const title of ["Buttons", "Links", "After words", "Deep", "Danger", "Quiet chip", "Suffix", "Live"])
      if (title !== "Quiet chip") expect(Math.abs(cells[title]!.word! - 22), `${title} ${cells[title]!.word}`).toBeLessThanOrEqual(0.5);
    for (const [name, deed] of [
      ["Approve", "approve"],
      ["Reject", "reject"],
    ] as const) {
      const box = (await page.getByRole("button", { name }).boundingBox())!;
      for (const x of [box.x + 10, box.x + box.width - 10]) {
        await page.evaluate(() => delete document.body.dataset.ran);
        await page.mouse.click(x, box.y + box.height / 2);
        expect(await page.evaluate(() => document.body.dataset.ran), `${name} at ${x - box.x}`).toBe(deed);
      }
    }
    await settled(page);
    // each link answers up to its own end, and the words before a link are not part of it
    const at = (name: string, end: "start" | "end") =>
      page
        .getByRole("link", { name, exact: true })
        .first()
        .evaluate((link, end) => {
          const range = document.createRange();
          range.selectNodeContents(link);
          const box = range.getBoundingClientRect();
          const x = end === "end" ? box.right - 2 : box.left - 4;
          return (
            document
              .elementFromPoint(x, box.top + box.height / 2)
              ?.closest("a")
              ?.textContent?.trim() ?? null
          );
        }, end);
    expect(await at("Invoice", "end")).toBe("Invoice");
    expect(await at("Receipt", "end")).toBe("Receipt");
    expect(await at("Invoice 12", "start")).toBeNull();
    // a button that is all its cell shows takes the sign into its area
    const danger = page.getByRole("button", { name: "Remove" });
    const sign = (await page.locator("tbody td:has(.k2-btn[data-danger]) .k2-cell-sign").boundingBox())!;
    expect((await danger.boundingBox())!.x).toBeLessThanOrEqual(sign.x);
  });
});

for (const theme of ["light", "dark"] as const)
  test(`${theme}: no words, no sign; the sign has the tone of its word and stands at one height`, async () => {
    await withPage("mixed", { width: 5200, theme }, async (page, server) => {
      const cells = await mixed(page);
      const quiet = cells.Buttons!.sign;
      for (const title of ["Empty text", "Empty tone", "Empty show", "Empty part"]) expect(cells[title]!.sign, title).toBeNull();
      const coloured = ["Deep", "Danger", "Chip", "Chip warn", "Chip bad", "Chip running", "Quiet warn", "Quiet bad", "Proposed", "Yours"];
      for (const title of coloured) {
        expect(cells[title]!.sign, title).toBe(cells[title]!.ink);
        expect(cells[title]!.sign, title).not.toBe(quiet);
      }
      const plain = [
        "Quiet chip",
        "Quiet ok",
        "Quiet running",
        "Quiet neutral",
        "Quiet open",
        "Chip neutral",
        "Chip open",
        "Suffix",
        "Live",
        "Links",
        "End",
      ];
      for (const title of plain) expect(cells[title]!.sign, title).toBe(quiet);
      const tops = Object.values(cells).flatMap((cell) => (cell.top === null ? [] : [cell.top]));
      expect(new Set(tops).size, String(tops)).toBe(1);
      // the server's picture already has no sign where there is no word
      for (const title of ["Empty text", "Empty tone", "Empty show", "Empty part"])
        expect(
          server![title]!.cells.map((cell) => cell.sign),
          title,
        ).toEqual([null]);
      expect(server!.Deep!.cells[0]!.sign).not.toBeNull();
      // a word and its tone that change in place take the sign with them
      await page.getByRole("button", { name: "Set late" }).click();
      await page.waitForFunction(() => document.querySelector('.k2-cell-sign[data-tone="bad"] ~ .k2-text[data-tone="bad"]') !== null);
      await settled(page);
      const after = await mixed(page);
      expect(after.Live!.sign).toBe(after.Live!.ink);
    });
  });

test("two texts of a cell keep the sign with the first one, beside and under each other", async () => {
  for (const width of [1440, 600])
    await withPage("pairs", { width }, async (page) => {
      const cells = await page
        .locator("tbody tr")
        .first()
        .evaluate((row) => {
          const texts = (cell: Element) =>
            [...cell.querySelectorAll(".k2-cell-line")].map((line) => {
              const range = document.createRange();
              range.selectNodeContents(
                [...line.childNodes].findLast((node) => node.nodeType !== Node.COMMENT_NODE && node.textContent?.trim())!,
              );
              const head = cell.closest("table")!.querySelectorAll("thead th")[(cell as HTMLTableCellElement).cellIndex]!;
              const start = head.getBoundingClientRect().left + parseFloat(getComputedStyle(head).paddingLeft);
              const box = range.getBoundingClientRect();
              const sign = line.querySelector(".k2-cell-sign")?.getBoundingClientRect();
              return { left: box.left - start, right: box.right - start, top: box.top, sign: sign ? box.left - sign.right : null };
            });
          return { state: texts(row.children[1]!), amount: texts(row.children[2]!) };
        });
      for (const [first, second] of [cells.state, cells.amount] as const) {
        expect(Math.abs(first!.sign! - 6), `${width} sign`).toBeLessThanOrEqual(0.5);
        expect(second!.sign).toBeNull();
      }
      const [first, second] = cells.state;
      expect(Math.abs(first!.left - 22), `${width} first ${first!.left}`).toBeLessThanOrEqual(0.5);
      if (width === 1440) {
        expect(second!.top, "beside").toBeLessThan(first!.top + 10);
        expect(Math.abs(second!.left - first!.right - 8), `gap ${second!.left - first!.right}`).toBeLessThanOrEqual(0.5);
        // in an end column the second text stands before the number, and before its sign
        const [number, unit] = cells.amount;
        expect(Math.abs(number!.left - unit!.right - 30), `end gap ${number!.left - unit!.right}`).toBeLessThanOrEqual(0.5);
      } else expect(Math.abs(second!.left - 22), `under ${second!.left}`).toBeLessThanOrEqual(0.5);
    });
});
