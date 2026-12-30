import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { Chip } = await import("./marks");
const { List, Row, Table } = await import("./content");
const { LocaleProvider } = await import("../intl/locale");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// a badge with its arrow needs more than the 160 px of a column without a width
const amountWidth = { min: 100, default: 200 };
const markup = (locale: string, variant?: "mark" | "mixed" | "ledger") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(Table<string>, {
          label: "Payments",
          rows: ["Order 2026-42"],
          columns: [
            { title: "Order", cell: (name) => ({ lines: [name, "Oak dining table"] }) },
            {
              title: "Received",
              align: "end",
              width: amountWidth,
              cell: () =>
                createComponent(Chip, { amount: "in", variant: variant === "mark" ? "mark" : undefined, children: "+ 1.250,00 €" }),
            },
            {
              title: "Paid",
              align: "end",
              width: amountWidth,
              cell: () => createComponent(Chip, { amount: "out", variant: variant ? "mark" : undefined, children: "− 532,30 €" }),
            },
          ],
        });
      },
    }),
  );

// One amount column, as an app with the approved direction language draws it: money in as a badge, money out as a mark,
// and a plain number, under each other in one table column and at the end of list rows. On the desktop the column also
// stands between two others; a phone table of three columns takes its phone form instead.
const ledger = (wide: boolean) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en",
      get children() {
        const amount = (kind: string) =>
          kind === "in"
            ? createComponent(Chip, { amount: "in", children: "+ 1.250,00 €" })
            : kind === "out"
              ? createComponent(Chip, { amount: "out", variant: "mark", children: "− 532,30 €" })
              : "− 80,00 €";
        return [
          ...(wide
            ? [
                createComponent(Table<string>, {
                  label: "Ledger",
                  rows: ["in", "out", "plain"],
                  columns: [
                    { title: "Entry", cell: (kind) => `Order ${kind}` },
                    { title: "Amount", align: "end", width: amountWidth, cell: amount },
                    { title: "Booked", cell: () => "3 Nov." },
                  ],
                }),
              ]
            : []),
          createComponent(Table<string>, {
            label: "Ledger at the end",
            rows: ["in", "out", "plain"],
            columns: [
              { title: "Entry", cell: (kind) => `Order ${kind}` },
              { title: "Amount", align: "end", width: amountWidth, cell: amount },
            ],
          }),
          createComponent(List, {
            label: "Ledger rows",
            get children() {
              return ["in", "out", "plain"].map((kind) => createComponent(Row, { lines: [`Order ${kind}`], end: amount(kind) }));
            },
          }),
          // the phone form of a table puts the amount where a row's time stands
          createComponent(List, {
            label: "Ledger rows with time",
            get children() {
              return ["in", "out", "plain"].map((kind) => createComponent(Row, { lines: [`Order ${kind}`, "3 Nov."], time: amount(kind) }));
            },
          }),
        ];
      },
    }),
  );

const open = async (theme: string, tones: boolean, variant?: "mark" | "mixed" | "ledger", locale = "en", width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const inks = theme === "dark" ? ["#5eead4", "#c4b5fd"] : ["#0f766e", "#6d28d9"];
  await page.route("http://amount-tokens.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="${locale}" data-theme="${theme}"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;min-height:100%}body{background:var(--k2-surface)}</style></head><body class="k2-ui" data-theme="${theme}" ${tones ? `style="--k2-amount-in:${inks[0]};--k2-amount-out:${inks[1]}"` : ""}>${variant === "ledger" ? ledger(width >= 1024) : markup(locale, variant)}</body></html>`,
    });
  });
  await page.goto("http://amount-tokens.test/");
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await settled(page);
  return page;
};

for (const theme of ["light", "dark"])
  for (const tones of [false, true])
    for (const variant of [undefined, "mark"] as const)
      test(`${theme}, ${tones ? "teal and violet inks" : "neutral fallback"}, ${variant ?? "badge"}: readable direction and row typography`, async () => {
        const page = await open(theme, tones, variant);
        try {
          for (const direction of ["in", "out"]) {
            const chip = page.locator(`.k2-chip[data-direction="${direction}"]`);
            const found = await chip.evaluate((element, direction) => {
              const style = getComputedStyle(element);
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const context = canvas.getContext("2d");
              if (!context) throw new Error("Missing canvas context");
              const luminance = (color: string) => {
                context.fillStyle = color;
                context.fillRect(0, 0, 1, 1);
                const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
                  const channel = value / 255;
                  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
              };
              const probe = document.createElement("span");
              probe.style.color = `var(--k2-amount-${direction},var(${direction === "in" ? "--k2-text" : "--k2-text-2"}))`;
              element.append(probe);
              const expected = getComputedStyle(probe).color;
              probe.style.color = "var(--k2-surface)";
              const surface = getComputedStyle(probe).color;
              probe.remove();
              const ratio = (ground: string) => {
                const text = luminance(style.color);
                const background = luminance(ground);
                return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
              };
              const mark = element.getAttribute("data-variant") === "mark";
              const arrow = getComputedStyle(element.querySelector(".k2-icon")!);
              return {
                color: style.color,
                expected,
                background: style.backgroundColor,
                weight: style.fontWeight,
                rowWeight: getComputedStyle(element.closest("tr")!).fontWeight,
                contrast: ratio(mark ? surface : style.backgroundColor),
                arrowContrast: ratio(mark ? surface : arrow.backgroundColor),
                circle: arrow.borderRadius,
              };
            }, direction);
            expect(found.color).toBe(found.expected);
            expect(found.contrast).toBeGreaterThanOrEqual(4.5);
            expect(found.arrowContrast).toBeGreaterThanOrEqual(4.5);
            expect(found.weight).toBe(found.rowWeight);
            expect(found.weight).toBe("400");
            if (variant === "mark") {
              expect(found.background).toBe("rgba(0, 0, 0, 0)");
              expect(Number.parseFloat(found.circle)).toBeGreaterThanOrEqual(10);
            }
            expect(await chip.ariaSnapshot()).toContain(direction === "in" ? 'img "incoming"' : 'img "outgoing"');
          }
          // the row's three looks: the name a step bolder (the table sets it, #7367), the quiet line under it and the
          // amounts in the weight of the row; a badge and a mark look the same, and nothing else has words here
          const looks = await page.locator("tbody tr").evaluate((row) => {
            const found: Record<string, string[]> = {};
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const parent = walker.currentNode.parentElement;
              if (!walker.currentNode.textContent?.trim() || !parent || parent.closest(".ti")) continue;
              const kind = parent.closest(".k2-chip[data-kind=amount]")
                ? "amount"
                : parent.closest(".k2-cell-line[data-second]")
                  ? "quiet line"
                  : parent.closest(".k2-cell-line[data-name]")
                    ? "name"
                    : "other";
              const style = getComputedStyle(parent);
              const look = `${style.fontSize}/${style.fontWeight}`;
              found[kind] ??= [];
              if (!found[kind].includes(look)) found[kind].push(look);
            }
            return found;
          });
          expect(looks).toEqual({ name: ["13px/500"], "quiet line": ["12px/400"], amount: ["13px/400"] });
        } finally {
          await page.close();
        }
      });

test("the direction names follow the inherited German locale", async () => {
  const page = await open("light", true, "mixed", "de");
  try {
    expect(await page.locator('.k2-chip[data-direction="in"]').ariaSnapshot()).toContain('img "eingehend"');
    expect(await page.locator('.k2-chip[data-direction="out"]').ariaSnapshot()).toContain('img "ausgehend"');
  } finally {
    await page.close();
  }
});

for (const theme of ["light", "dark"])
  test(`${theme}: badge and mark share the primary baseline and centre their circles on the amount capitals`, async () => {
    const page = await open(theme, true, "mixed");
    try {
      const found = await page.locator("tbody tr").evaluate((row) => {
        const before = row.getBoundingClientRect().height;
        const baseline = (text: Element) => {
          // A zero-size inline-block exposes the actual text baseline at its bottom edge, without guessed ascent.
          const probe = document.createElement("span");
          probe.style.cssText = "display:inline-block;width:0;height:0;padding:0;margin:0;border:0;vertical-align:baseline";
          text.append(probe);
          const y = probe.getBoundingClientRect().top;
          probe.remove();
          return y;
        };
        const primary = baseline(row.querySelector("td:first-child .k2-cell-line")!);
        const amounts = [...row.querySelectorAll(".k2-chip[data-kind=amount]")].map((chip) => {
          const text = chip.querySelector(".k2-chip-text")!;
          const y = baseline(text);
          const font = getComputedStyle(text);
          const context = document.createElement("canvas").getContext("2d")!;
          context.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
          // Numbers occupy the cap height. Measure the loaded font's capitals instead of the full line box.
          const textCentre = y - context.measureText("H").actualBoundingBoxAscent / 2;
          const circle = chip.querySelector(".k2-icon")!.getBoundingClientRect();
          return {
            mark: chip.getAttribute("data-variant") === "mark",
            baseline: y,
            circleOffset: Math.abs(circle.top + circle.height / 2 - textCentre),
            height: chip.getBoundingClientRect().height,
            circleHeight: circle.height,
            circleWidth: circle.width,
          };
        });
        return { before, after: row.getBoundingClientRect().height, primary, amounts };
      });
      expect(found.after).toBe(found.before);
      expect(found.amounts.length).toBe(2);
      for (const amount of found.amounts) {
        expect(Math.abs(amount.baseline - found.primary), JSON.stringify(found)).toBeLessThanOrEqual(1);
        expect(amount.circleOffset, JSON.stringify(amount)).toBeLessThanOrEqual(1);
        expect(amount.height).toBe(amount.mark ? 20 : 32);
        expect(amount.circleHeight).toBe(20);
        expect(amount.circleWidth).toBe(20);
      }
    } finally {
      await page.close();
    }
  });

for (const [width, theme, dir] of [
  [1440, "light", "ltr"],
  [1440, "dark", "ltr"],
  [390, "light", "ltr"],
  [390, "dark", "ltr"],
  [1440, "light", "rtl"],
  [390, "light", "rtl"],
] as const)
  test(`${width} px, ${theme}, ${dir}: in one column money in and out end their figures on one edge, and their boxes on the column's`, async () => {
    const page = await open(theme, true, "ledger", "en", width);
    try {
      if (dir === "rtl") {
        await page.evaluate(() => {
          document.documentElement.dir = "rtl";
        });
        await settled(page);
      }
      const found = await page.evaluate(() => {
        // the end side as one growing number: right in LTR, left (negated) in RTL
        const rtl = getComputedStyle(document.body).direction === "rtl";
        const end = (box: DOMRect) => (rtl ? -box.left : box.right);
        // The end of the last visible glyph run of an element: its text, not its box (a badge pads its words).
        const textEnd = (element: Element) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let last: Text | undefined;
          while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            if (node.textContent?.trim() && !node.parentElement?.closest(".ti")) last = node;
          }
          if (!last) throw new Error("no text in amount");
          const range = document.createRange();
          range.selectNodeContents(last);
          return end(range.getBoundingClientRect());
        };
        // the rows hold money in (a badge), money out (a mark) and a plain number, in this order
        const amount = (holder: Element, row: Element) => {
          const chip = holder.querySelector(".k2-chip[data-kind=amount]");
          const figures = textEnd(holder);
          return { figures, box: chip ? end(chip.getBoundingClientRect()) : figures, row: row.getBoundingClientRect().height };
        };
        const tables = [...document.querySelectorAll<HTMLTableElement>(".k2-table")].map((table) => {
          const column = [...table.querySelectorAll("thead th")].findIndex((th) => th.textContent?.includes("Amount"));
          return {
            head: textEnd(table.querySelectorAll("thead th")[column]!),
            amounts: [...table.querySelectorAll("tbody tr")].map((row) => amount(row.children[column]!, row)),
          };
        });
        const lists = [...document.querySelectorAll(".k2-list")].map((list) => ({
          head: undefined,
          amounts: [...list.querySelectorAll(":scope > .k2-row")].map((row) =>
            amount(row.querySelector(".k2-row-end, .k2-row-time")!, row),
          ),
        }));
        const cut = [...document.querySelectorAll<HTMLElement>(".k2-chip[data-kind=amount] > .k2-chip-text")]
          .filter((text) => text.scrollWidth > text.clientWidth)
          .map((text) => text.textContent);
        return { tables, lists, cut };
      });
      const detail = JSON.stringify(found);
      expect(found.cut, detail).toEqual([]);
      expect(found.tables.length, detail).toBe(width >= 1024 ? 2 : 1);
      expect(found.lists.length, detail).toBe(2);
      // RTL: only rows; a table does not mirror yet (#5855)
      for (const group of dir === "rtl" ? found.lists : [...found.tables, ...found.lists]) {
        const [money, paid, plain] = group.amounts;
        // the figures of both directions end on one edge (the approved direction language: the mark keeps the badge's box)
        expect(Math.abs(money!.figures - paid!.figures), detail).toBeLessThanOrEqual(1);
        // their boxes end on the column's edge, where a plain number and the column's title end
        expect(Math.abs(money!.box - plain!.box), detail).toBeLessThanOrEqual(1);
        expect(Math.abs(paid!.box - plain!.box), detail).toBeLessThanOrEqual(1);
        if (group.head !== undefined) {
          expect(Math.abs(plain!.box - group.head), detail).toBeLessThanOrEqual(1);
          // a badge, a mark and a plain number keep one row height
          expect(new Set(group.amounts.map((entry) => entry.row)).size, detail).toBe(1);
        }
      }
    } finally {
      await page.close();
    }
  });
