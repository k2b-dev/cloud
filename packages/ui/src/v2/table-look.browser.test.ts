import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { paintedContrast } from "../../test/painted-contrast";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { TableLook } from "../../test/v2-table-look.fixture";
import type { TableLayoutValue } from "./table-layout";

// Every form of the shared Table has one look (#7367, test/v2-table-look.fixture.tsx): the same heads, the same lines, the
// same step under the pointer. The page is the server's picture first and is hydrated after it. Colours are read off a
// picture, because a line that a style names may still be covered or drawn over another one.

const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));
const dist = resolve(import.meta.dir, "../../dist");
const temp = mkdtempSync(join(tmpdir(), "k2-table-look-"));

let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-table-look.server").render;
beforeAll(async () => {
  const file = join(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-table-look.server.tsx", "ssr"));
  ({ render } = await import(file));
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-look.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

type Theme = "light" | "dark";
type Options = { width?: number; theme?: Theme; app?: string; initial?: TableLayoutValue; forced?: boolean };
const strong = "#be123c";
const grey = "#6b7280";

/** The server's picture alone; `live` hydrates it. */
const open = async (look: TableLook, { width = 1440, theme = "light", app = strong, initial, forced }: Options = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 520 }, reducedMotion: "reduce" });
  if (forced) await page.emulateMedia({ forcedColors: "active" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  await page.route("http://table-look.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    const { html, script } = render(look, initial);
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8">${script}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } body { --k2-app: ${app}; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${html}</div><script>window.__tableLook = ${JSON.stringify({ look, initial })}</script></body></html>`,
    });
  });
  await page.goto("http://table-look.test/");
  // away from every row, so none is under the pointer yet
  await page.mouse.move(width - 1, 519);
  await settled(page);
  const live = async () => {
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
  };
  return { page, errors, live };
};
const withLook = async (look: TableLook, options: Options, run: (page: Page) => Promise<void>) => {
  const { page, errors, live } = await open(look, options);
  try {
    await live();
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Rgb = readonly [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
/** `share` percent of a colour over a ground. */
const mix = (ink: Rgb, share: number, ground: Rgb): Rgb =>
  ground.map((base, at) => Math.round(base + ((ink[at]! - base) * share) / 100)) as unknown as Rgb;

// `head` is the ground of the column heads, `group` of a group's head; in dark both lie between two steps (#7567)
const themes = {
  light: {
    white: rgb("#ffffff"),
    head: rgb("#f2f3f5"),
    group: rgb("#f8f9fa"),
    under: rgb("#e8eaed"),
    hover: rgb("#f2f3f5"),
    ink: rgb("#1b1e24"),
    line: 7,
  },
  dark: {
    white: rgb("#11151b"),
    head: mix(rgb("#29313a"), 50, rgb("#20242a")),
    group: mix(rgb("#20242a"), 50, rgb("#161a20")),
    under: rgb("#29313a"),
    hover: rgb("#20242a"),
    ink: rgb("#fafafa"),
    line: 9,
  },
} as const;
const grounds = (theme: Theme, app: string) => {
  const { white, hover } = themes[theme];
  const blue = rgb("#2563eb");
  const chosen = rgb(theme === "light" ? "#eff6ff" : "#172554");
  const step = theme === "light" ? 7 : 13;
  const open = mix(rgb(app), theme === "light" ? 7 : 18, white);
  return {
    white: { rest: white, hover },
    chosen: { rest: chosen, hover: mix(blue, step, chosen) },
    open: { rest: open, hover: mix(rgb(app), step, open) },
  };
};
/** A mix rounds once in the browser and once here. */
const near = (found: Rgb, wanted: Rgb) => found.every((value, at) => Math.abs(value - wanted[at]!) <= 1);
const expectNear = (label: string, found: Rgb, wanted: Rgb) =>
  expect({ label, found: near(found, wanted) ? wanted : found }).toEqual({ label, found: wanted });

/** The painted colours at these places. */
const paint = async (page: Page, places: readonly (readonly [number, number])[]): Promise<Rgb[]> => {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, places }) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${png}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.width;
      canvas.height = picture.height;
      const pixels = canvas.getContext("2d", { willReadFrequently: true })!;
      pixels.drawImage(picture, 0, 0);
      return places.map(([x, y]) => {
        const [r, g, b] = pixels.getImageData(x, y, 1, 1).data;
        return [r!, g!, b!] as const;
      });
    },
    { png, places },
  );
};

/** The row of an order, in columns. */
const rowOf = (page: Page, name: string) => page.locator("table > tbody > tr").filter({ hasText: name }).first();
const cellsOf = (page: Page, name: string) =>
  rowOf(page, name).evaluate((row) =>
    [...(row as HTMLTableRowElement).cells]
      .filter((cell) => cell.getClientRects().length > 0)
      .map((cell) => {
        const { left, right, top, bottom } = cell.getBoundingClientRect();
        return { left: Math.round(left), right: Math.round(right), top: Math.round(top), bottom: Math.round(bottom) };
      }),
  );

const inColumns: TableLook[] = ["plain", "groups", "long", "personal", "select", "controls", "tree", "frozen"];
const withGroups: TableLook[] = ["groups", "long", "personal", "select", "touch", "frozen"];

for (const theme of ["light", "dark"] as const)
  test(`${theme}: column heads and group heads are 36 px high and each stand on their own ground in every form`, async () => {
    // a browser writes a mix of two steps as a colour in srgb and a plain step as rgb
    const same = (value: string, wanted: Rgb) =>
      near(
        (value.startsWith("color(")
          ? value
              .match(/[\d.]+/g)!
              .slice(0, 3)
              .map((part) => Math.round(Number(part) * 255))
          : value.match(/\d+/g)!.slice(0, 3).map(Number)) as unknown as Rgb,
        wanted,
      )
        ? "as wanted"
        : value;
    const check = (width: number) => async (look: TableLook) =>
      withLook(look, { width, theme }, async (page) => {
        const found = await page.evaluate(() => {
          const shown = (element: Element) => element.getClientRects().length > 0;
          const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(shown);
          return {
            heads: all("thead > tr > :is(th, td)").map((cell) => ({
              height: cell.getBoundingClientRect().height,
              ground: getComputedStyle(cell).backgroundColor,
            })),
            groups: all("tr[data-group] > td, .k2-table-phone .k2-bar[data-group]").map((head) => {
              const label = getComputedStyle(head.querySelector(".k2-group-label")!);
              const count = getComputedStyle(head.querySelector(".k2-group-row-count")!);
              return {
                height: head.getBoundingClientRect().height,
                ground: getComputedStyle(head).backgroundColor,
                text: `${label.fontWeight} ${label.fontSize}/${label.lineHeight}`,
                quiet: count.color !== label.color && Number(count.fontWeight) < 600,
                chevron: head.querySelectorAll("button .k2-icon").length,
                line: getComputedStyle(head, "::before").content,
              };
            }),
          };
        });
        const { white, head, group: band } = themes[theme];
        const height = look === "touch" ? 50 : look === "card" ? 20 : 36;
        for (const cell of found.heads)
          expect({ look, width, cell: { ...cell, ground: same(cell.ground, look === "card" ? white : head) } }).toEqual({
            look,
            width,
            cell: { height, ground: "as wanted" },
          });
        if (width === 1440) expect(found.heads.length).toBeGreaterThan(1);
        expect({ look, width, groups: found.groups.length > 0 }).toEqual({ look, width, groups: withGroups.includes(look) });
        for (const group of found.groups)
          expect({ look, width, group: { ...group, ground: same(group.ground, band) } }).toEqual({
            look,
            width,
            group: { height: 36, ground: "as wanted", text: "400 13px/20px", quiet: true, chevron: 1, line: "none" },
          });
      });
    const all: TableLook[] = [...inColumns, "card", "values", "touch"];
    for (const width of [1440, 390]) for (let at = 0; at < all.length; at += 4) await Promise.all(all.slice(at, at + 4).map(check(width)));
  }, 60_000);

for (const theme of ["light", "dark"] as const)
  for (const app of [strong, grey])
    test(`${theme}, app ${app}: every line has one value on every ground, and a row under the pointer goes one step`, async () => {
      const { head, under, ink, line } = themes[theme];
      const ground = grounds(theme, app);
      const over = (base: Rgb) => mix(ink, line, base);
      const check = (look: TableLook) =>
        withLook(look, { theme, app }, async (page) => {
          // the head: its lines, and the stronger one under it
          const cells = await page.evaluate(() =>
            [...document.querySelectorAll("thead > tr > *")].map((cell) => {
              const { left, top, bottom } = cell.getBoundingClientRect();
              return { left: Math.round(left), top: Math.round(top), bottom: Math.round(bottom), bare: cell.matches("[data-select] + *") };
            }),
          );
          const base = head;
          const inner = cells.filter((cell, at) => at > 0 && !cell.bare && cell.left < 1440);
          const drawn = await paint(
            page,
            inner.flatMap((cell) => [[cell.left, cell.top + 5] as const, [cell.left, cell.bottom - 1] as const]),
          );
          // the cells of a row's symbols have no line before them, except the "…" that stands alone
          const symbols = look === "controls" ? 2 : 0;
          for (const at of inner.keys()) {
            const without = at >= inner.length - symbols;
            expectNear(`${look}, head, column ${at}`, drawn[2 * at]!, without ? base : over(base));
            expectNear(`${look}, under the head, column ${at}`, drawn[2 * at + 1]!, under);
          }
          const names =
            look === "tree"
              ? ([["Drawings", "white"]] as const)
              : ([
                  ["Oak shelf", "white"],
                  ...(["select", "controls", "frozen"].includes(look) ? ([["Walnut table", "chosen"]] as const) : []),
                  ["Maple chair", "open"],
                ] as const);
          for (const [name, kind] of names)
            for (const hovered of [false, true]) {
              if (hovered) await hoverInPlace(rowOf(page, name));
              else await page.mouse.move(1439, 519);
              await settled(page);
              const row = await cellsOf(page, name);
              const stands = ground[kind][hovered ? "hover" : "rest"];
              const chosen = row.filter((cell) => cell.right <= 1440);
              const found = await paint(
                page,
                chosen.flatMap((cell) => [
                  [cell.right - 3, cell.top + 3] as const,
                  [cell.right - 3, cell.bottom - 1] as const,
                  [cell.left, cell.top + 5] as const,
                  [cell.left, cell.bottom - 1] as const,
                ]),
              );
              const boxes = ["select", "controls", "frozen"].includes(look) ? 1 : 0;
              for (const at of chosen.keys()) {
                const label = `${look}, ${kind}${hovered ? " under the pointer" : ""}, column ${at}`;
                const [rest, below, before, crossing] = found.slice(4 * at, 4 * at + 4);
                expectNear(`${label}: ground`, rest!, stands);
                expectNear(`${label}: line under the row`, below!, over(stands));
                const lined = at > boxes && at < chosen.length - symbols;
                expectNear(`${label}: line before the column`, before!, lined ? over(stands) : stands);
                expectNear(`${label}: crossing`, crossing!, over(stands));
              }
            }
        });
      const looks: TableLook[] = ["plain", "long", "personal", "select", "controls", "tree", "frozen"];
      for (let at = 0; at < looks.length; at += 4) await Promise.all(looks.slice(at, at + 4).map(check));
    }, 60_000);

test("a row keeps the ground of the pointer while its menu is open, and every cell changes in the same picture", async () => {
  await withLook("controls", {}, async (page) => {
    const fills = (name: string) =>
      rowOf(page, name).evaluate((row) =>
        [...(row as HTMLTableRowElement).cells].map((cell) => {
          const style = getComputedStyle(cell);
          return `${style.backgroundColor} ${style.transitionDuration}`;
        }),
      );
    for (const name of ["Oak shelf", "Walnut table", "Maple chair"]) {
      const row = rowOf(page, name);
      const rest = await fills(name);
      expect(new Set(rest).size).toBe(1);
      await hoverInPlace(row);
      await settled(page);
      const hovered = await fills(name);
      expect(new Set(hovered).size).toBe(1);
      expect(hovered).not.toEqual(rest);
      expect(hovered[0]).toEndWith(" 0s");
      await row.locator("[data-row-menu] button").click();
      await page.getByRole("menuitem", { name: "Copy" }).waitFor();
      await page.mouse.move(1439, 519);
      await settled(page);
      expect(await fills(name)).toEqual(hovered);
      await page.keyboard.press("Escape");
      await page.getByRole("menuitem", { name: "Copy" }).waitFor({ state: "hidden" });
      await page.mouse.move(1439, 519);
      await settled(page);
      expect(await fills(name)).toEqual(rest);
    }
  });
}, 30_000);

test("the name is underlined exactly where a press opens the row, and one row shows one pointer", async () => {
  await withLook("controls", {}, async (page) => {
    const name = (row: string) =>
      rowOf(page, row).evaluate((row) => {
        const line = row.querySelector<HTMLElement>(".k2-cell-line[data-name]")!;
        const words = line.querySelector(".k2-row-open") ?? line;
        const style = getComputedStyle(words);
        return { weight: style.fontWeight, underlined: style.textDecorationLine === "underline" };
      });
    const at = async (row: string, column: number, place?: { x: number; y: number }) => {
      await hoverInPlace(rowOf(page, row).locator(":scope > td").nth(column), place);
      await settled(page);
      const pointer = await page.evaluate(() => {
        const cell = [...document.querySelectorAll("td:hover")].at(-1)!;
        const { left, top } = cell.getBoundingClientRect();
        return getComputedStyle(document.elementFromPoint(left + 3, top + 3)!).cursor;
      });
      return { ...(await name(row)), pointer };
    };
    const opens = { weight: "500", underlined: true, pointer: "pointer" };
    const other = { weight: "500", underlined: false, pointer: "pointer" };
    expect(await name("Oak shelf")).toEqual({ weight: "500", underlined: false });
    const corner = { x: 3, y: 3 };
    // the name, the air of a cell and an amount open the row; the cells: box, name, link, button, editor, amount, symbol, "…"
    for (const column of [1, 2, 3, 5, 6]) expect({ column, ...(await at("Oak shelf", column, corner)) }).toEqual({ column, ...opens });
    // a box, the link of another column, a button, an editor, a symbol and the "…" do something of their own
    const row = rowOf(page, "Oak shelf");
    for (const target of [
      row.locator("[data-select] input"),
      row.getByRole("link", { name: "Northwind Studio" }),
      row.getByRole("button", { name: "Print Oak shelf" }).first(),
      row.locator(".k2-cell-edit"),
      row.locator("[data-row-action] button"),
      row.locator("[data-row-menu] button"),
    ]) {
      await hoverInPlace(target);
      await settled(page);
      expect({ target: String(target), ...(await name("Oak shelf")) }).toEqual({
        target: String(target),
        weight: other.weight,
        underlined: false,
      });
    }
    expect(await at("Oak shelf", 4, corner)).toEqual(other);
  });
  // rows that open nothing
  await withLook("card", {}, async (page) => {
    const cells = rowOf(page, "Oak shelf").locator(":scope > td");
    for (const column of [0, 1, 2]) {
      await hoverInPlace(cells.nth(column));
      await settled(page);
      const found = await cells.evaluateAll((cells) =>
        cells.map((cell) => {
          const style = getComputedStyle(cell.querySelector(".k2-cell-line")!);
          return `${style.textDecorationLine} ${style.cursor}`;
        }),
      );
      expect({ column, found }).toEqual({ column, found: Array(3).fill("none default") });
    }
  });
}, 30_000);

// Every form of the table with every kind of row in it: columns and the phone's rows; plain, with groups, as a long
// list, with personal columns, with boxes, as a tree. `opens`: a press on a row opens it.
// The scenes with sums and many short runs are no forms of their own.
type FormLook = Exclude<TableLook, "amounts" | "runs" | "amounts-dialog" | "amounts-nested">;
const forms: Record<FormLook, { opens: boolean; phone: boolean }> = {
  plain: { opens: true, phone: true },
  groups: { opens: true, phone: false },
  long: { opens: true, phone: true },
  personal: { opens: true, phone: true },
  select: { opens: true, phone: true },
  controls: { opens: true, phone: true },
  "long-select": { opens: true, phone: true },
  "long-controls": { opens: true, phone: true },
  tree: { opens: true, phone: true },
  frozen: { opens: true, phone: true },
  card: { opens: false, phone: false },
  values: { opens: false, phone: true },
  "long-values": { opens: false, phone: true },
  touch: { opens: false, phone: true },
};
for (const width of [1440, 390])
  test(`${width} px: in every form the name has weight 500, and only the pointer on a row that opens underlines it`, async () => {
    const check = async (look: FormLook) => {
      const { opens, phone } = forms[look];
      const compact = width === 390 && phone;
      await withLook(look, { width }, async (page) => {
        const rows = page.locator(
          compact ? ".k2-table-phone .k2-row:visible" : "tbody > tr:not([data-group], .k2-virtual-gap, [aria-hidden]):visible",
        );
        const title = compact ? ".k2-row-title" : ":scope > td .k2-cell-line[data-name]";
        const read = (row: Locator) =>
          row.evaluate((row, title) => {
            const line = row.querySelector(title)!;
            const drawn = [line, ...line.querySelectorAll("*")].map((words) => getComputedStyle(words));
            return {
              weight: getComputedStyle(line).fontWeight,
              underlined: drawn.some((style) => style.textDecorationLine === "underline"),
              // the other cells of the row stay lighter
              lighter: [...row.querySelectorAll(".k2-cell-line:not([data-name], [data-second])")].every(
                (cell) => getComputedStyle(cell).fontWeight === "400",
              ),
            };
          }, title);
        const names = look === "tree" ? ["Drawings"] : ["Oak shelf", "Walnut table", ...(look === "card" ? [] : ["Maple chair"])];
        for (const name of names) {
          const row = rows.filter({ hasText: name }).first();
          await page.mouse.move(width - 1, 519);
          await settled(page);
          const label = { look, name };
          expect({ ...label, rest: await read(row) }).toEqual({ ...label, rest: { weight: "500", underlined: false, lighter: true } });
          const words = row.locator(title).first();
          const box = (await words.boundingBox())!;
          await page.mouse.move(box.x + 6, box.y + box.height / 2);
          await settled(page);
          const over = { weight: "500", underlined: opens, lighter: true };
          expect({ ...label, over: await read(row) }).toEqual({ ...label, over });
          // a box does something of its own
          const choice = row.getByRole("checkbox");
          if (opens && (await choice.count()) > 0) {
            await hoverInPlace(choice);
            await settled(page);
            expect({ ...label, box: await read(row) }).toEqual({ ...label, box: { ...over, underlined: false } });
          }
        }
      });
    };
    const all = Object.keys(forms) as FormLook[];
    for (let at = 0; at < all.length; at += 4) await Promise.all(all.slice(at, at + 4).map(check));
  }, 60_000);

// A long list puts every row in a slot of its own, so its rules have other selectors than those of a plain table. Both
// must win and lose against the same rules, or two tables answer the pointer differently.
for (const theme of ["light", "dark"] as const)
  test(`${theme}: a long table looks like a plain one in every state of a row, in columns and in the phone's rows`, async () => {
    const states = (width: number) => async (look: TableLook) => {
      const found: Record<string, unknown> = {};
      await withLook(look, { width, theme }, async (page) => {
        for (const name of ["Oak shelf", "Walnut table", "Maple chair"]) {
          const row = page.locator("tbody > tr:visible, .k2-table-phone .k2-row:visible").filter({ hasText: name });
          const read = () =>
            row.evaluate((row) =>
              [row, ...row.querySelectorAll("*")]
                .filter((element) => !element.closest("[popover], dialog"))
                .map((element) => {
                  const style = getComputedStyle(element);
                  return [
                    `${element.tagName.toLowerCase()}.${element.classList[0] ?? ""}`,
                    style.color,
                    style.backgroundColor,
                    style.backgroundImage,
                    style.fontWeight,
                    `${style.textDecorationLine} ${style.textDecorationColor}`,
                    `${style.borderBottomColor} ${style.boxShadow}`,
                    style.cursor,
                  ].join(", ");
                }),
            );
          const keep = async (state: string) => {
            await settled(page);
            found[`${name}, ${state}`] = await read();
          };
          await page.mouse.move(width - 1, 519);
          await keep("at rest");
          await hoverInPlace(width === 1440 ? row.locator(":scope > td").nth(5) : row);
          await keep("under the pointer");
          const words = row.locator(width === 1440 ? "[data-name] .k2-row-open" : ".k2-row-title").first();
          const { textDecorationLine } = await words.evaluate((words) => ({
            textDecorationLine: getComputedStyle(words).textDecorationLine,
          }));
          expect({ look, width, name, textDecorationLine }).toEqual({ look, width, name, textDecorationLine: "underline" });
          await row.locator("[data-row-deeds]").click();
          await page.getByRole("menuitem", { name: "Copy" }).waitFor();
          await page.mouse.move(width - 1, 519);
          await keep("with its menu open");
          await page.keyboard.press("Escape");
          await page.getByRole("menuitem", { name: "Copy" }).waitFor({ state: "hidden" });
        }
      });
      return found;
    };
    for (const width of [1440, 390]) {
      const [plain, long] = await Promise.all((["controls", "long-controls"] as const).map(states(width)));
      expect(long).toEqual(plain!);
    }
  }, 60_000);

test("the focus of the keyboard shows the ring and no underline, in columns and in the phone's rows", async () => {
  for (const width of [1440, 390])
    await withLook("plain", { width }, async (page) => {
      const link = page.locator(width === 1440 ? "tr .k2-row-open" : ".k2-row > .k2-row-open").first();
      const words = width === 1440 ? link : page.locator(".k2-table-phone .k2-row-title").first();
      for (let step = 0; step < 6 && !(await link.evaluate((node) => node === document.activeElement)); step++)
        await page.keyboard.press("Tab");
      await settled(page);
      expect(await link.evaluate((node) => node.matches(":focus-visible"))).toBe(true);
      const ring = await link.evaluate((node) => {
        const style = getComputedStyle(node);
        return style.outlineStyle !== "none" || getComputedStyle(node, "::after").boxShadow !== "none";
      });
      expect(ring).toBe(true);
      expect(await words.evaluate((node) => getComputedStyle(node).textDecorationLine)).toBe("none");
      expect(await words.evaluate((node) => getComputedStyle(node).fontWeight)).toBe("500");
    });
}, 30_000);

test("the phone's rows part by the same line, also beside a marked row, and go one step under a pointer", async () => {
  for (const theme of ["light", "dark"] as const) {
    const { ink, line } = themes[theme];
    const ground = grounds(theme, strong);
    await withLook("select", { width: 390, theme }, async (page) => {
      for (const [name, kind] of [
        ["Oak shelf", "white"],
        ["Walnut table", "chosen"],
        ["Maple chair", "open"],
      ] as const)
        for (const hovered of [false, true]) {
          const row = page.locator(".k2-table-phone .k2-row").filter({ hasText: name });
          if (hovered) await hoverInPlace(row);
          else await page.mouse.move(389, 519);
          await settled(page);
          const box = (await row.boundingBox())!;
          const [rest, below] = await paint(page, [
            [200, Math.round(box.y) + 3],
            [200, Math.round(box.y + box.height) - 1],
          ]);
          const stands = ground[kind][hovered ? "hover" : "rest"];
          const label = `${theme}, ${kind}${hovered ? " under the pointer" : ""}`;
          expectNear(`${label}: ground`, rest!, stands);
          expectNear(`${label}: line`, below!, mix(ink, line, stands));
        }
    });
  }
}, 30_000);

// A head that spans every column counts one that the window hides, and the browser gives a counted column without cells a
// share of the width: an empty column stood at the right edge and the name was too narrow.
test("a group head spans exactly the visible columns, in the server's picture and after every change of the width", async () => {
  const measure = (page: Page) =>
    page.evaluate(() => {
      const shown = (element: Element) => element.getClientRects().length > 0;
      const right = (element: Element) => Math.round(element.getBoundingClientRect().right * 2) / 2;
      const table = document.querySelector("table")!;
      const last = (selector: string) => [...table.querySelector(selector)!.children].filter(shown).at(-1)!;
      return {
        columns: [...table.querySelectorAll("thead > tr > *")].filter(shown).map((cell) => Math.round(cell.getBoundingClientRect().width)),
        heads: [...new Set([...table.querySelectorAll("tr[data-group] > td")].map(right))],
        ends: [right(table), right(last("thead > tr")), right(last("tbody > tr:not([data-group])"))],
      };
    });
  const widths = [1100, 880, 700, 470];
  const count = { groups: [5, 4, 4, 3], personal: [4, 4, 3], hidden: [3, 3, 2] } as const;
  for (const [name, look, initial] of [
    ["groups", "groups", undefined],
    ["personal", "personal", undefined],
    ["hidden", "personal", { hidden: ["state"] }],
  ] as const) {
    const sent = new Map<number, Awaited<ReturnType<typeof measure>>>();
    const check = (width: number, columns: number, found: Awaited<ReturnType<typeof measure>>) => {
      const label = `${name}, ${width} px`;
      expect({ label, columns: found.columns.length }).toEqual({ label, columns });
      // the pane may end on the pixel before the window
      expect({ label, edges: [...new Set([...found.heads, ...found.ends])] }).toEqual({ label, edges: [found.heads[0]!] });
      expect(Math.abs(found.heads[0]! - width)).toBeLessThanOrEqual(1);
    };
    for (const [at, columns] of count[name].entries()) {
      const width = widths[at]!;
      const { page, errors } = await open(look, { width, initial });
      try {
        const found = await measure(page);
        check(width, columns, found);
        sent.set(width, found);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
    await withLook(look, { width: 1100, initial }, async (page) => {
      for (const [at, columns] of [...count[name].entries(), ...[...count[name].entries()].reverse()]) {
        const width = widths[at]!;
        await page.setViewportSize({ width, height: 520 });
        await settled(page);
        const found = await measure(page);
        check(width, columns, found);
        // the browser's picture is the server's
        expect(found).toEqual(sent.get(width)!);
      }
    });
  }
}, 60_000);

test("a person who hides a column leaves no gap at the end", async () => {
  await withLook("personal", { width: 1100 }, async (page) => {
    const right = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => element.getBoundingClientRect().right);
    await page.getByRole("button", { name: /columns/i }).click();
    await page.getByRole("checkbox", { name: "State" }).click();
    await page.locator("thead th").filter({ hasText: "State" }).waitFor({ state: "detached" });
    await settled(page);
    expect(await right("tr[data-group] > td")).toBeCloseTo(await right("tbody > tr:not([data-group]) > td:last-child"), 1);
    expect(await right("tr[data-group] > td")).toBeCloseTo(await right("table"), 1);
  });
}, 30_000);

test("the head of the current group stays under the column head, and a key never leaves a row half hidden", async () => {
  await withLook("long", {}, async (page) => {
    const scroller = page.locator(".k2-scroll").first();
    const place = () =>
      page.evaluate(() => {
        const head = document.querySelector("thead th")!.getBoundingClientRect();
        const rows = document.querySelector(".k2-scroll")!.getBoundingClientRect();
        const group = [...document.querySelectorAll("tr[data-group] > td")].map((cell) => cell.getBoundingClientRect());
        const focused = document.activeElement?.closest("tr")?.getBoundingClientRect();
        return {
          head: Math.round(head.top - rows.top),
          group: group.some((box) => Math.abs(box.top - head.bottom) < 0.5 && box.height === 36),
          whole: focused ? focused.top >= head.bottom + 35.5 && focused.bottom <= rows.bottom + 0.5 : undefined,
          name: document.activeElement?.textContent,
        };
      });
    for (const top of [150, 1230, 5017]) {
      await scroller.evaluate((element, top) => element.scrollTo(0, top), top);
      await settled(page);
      expect({ top, ...(await place()) }).toMatchObject({ top, head: 0, group: true });
    }
    await scroller.evaluate((element) => element.scrollTo(0, 0));
    await settled(page);
    await page.locator("tr .k2-row-open").first().focus();
    for (const [key, name] of [
      ["End", "Birch frame 300"],
      ["ArrowUp", "Pine door 299"],
      ["Home", "Oak shelf 1"],
    ] as const) {
      await page.keyboard.press(key);
      await settled(page);
      expect({ key, ...(await place()) }).toEqual({ key, head: 0, group: true, whole: true, name });
    }
    // upwards into the rows under the sticky heads
    await page.keyboard.press("End");
    await settled(page);
    for (let step = 0; step < 16; step++) await page.keyboard.press("ArrowUp");
    await settled(page);
    expect(await place()).toMatchObject({ group: true, whole: true });
  });
}, 30_000);

// Forced colours drop grounds. WebKit has no forced colours.
test.skipIf(browserName === "webkit")(
  "forced colours keep the lines, and the open and the chosen row in a frame",
  async () => {
    await withLook("select", { forced: true }, async (page) => {
      const found = await page.evaluate(() => {
        const row = (name: string) =>
          [...document.querySelectorAll<HTMLTableRowElement>("tbody > tr")].find((row) => row.textContent?.includes(name))!;
        const cell = (name: string, at: number) => getComputedStyle(row(name).cells[at]!);
        return {
          under: cell("Oak shelf", 1).borderBottomWidth,
          before: [1, 2, 3, 4].map((at) => cell("Oak shelf", at).borderInlineStartWidth),
          frames: ["Oak shelf", "Walnut table", "Maple chair"].map((name) => getComputedStyle(row(name)).outlineStyle),
          name: getComputedStyle(row("Oak shelf").querySelector(".k2-row-open")!).textDecorationLine,
        };
      });
      // the tint under the pointer is a ground too, so a name that opens its row has its line at rest
      expect(found).toEqual({ under: "1px", before: ["0px", "1px", "1px", "1px"], frames: ["none", "solid", "solid"], name: "underline" });
    });
  },
  30_000,
);

// WebKit paints a shadow in every cell anew while the table scrolls, which made long tables four to seven times slower.
test("no cell of a long table draws its line with a shadow", async () => {
  await withLook("long", {}, async (page) => {
    const shadows = await page.evaluate(() =>
      [...document.querySelectorAll("table > * > tr > *")].map((cell) => getComputedStyle(cell).boxShadow),
    );
    expect(shadows.length).toBeGreaterThan(40);
    expect(new Set(shadows)).toEqual(new Set(["none"]));
  });
}, 30_000);

test("a table in a card keeps its small head and draws no lines", async () => {
  await withLook("card", {}, async (page) => {
    const found = await page.evaluate(() =>
      [...document.querySelectorAll("table > * > tr > *")].map((cell) => {
        const style = getComputedStyle(cell);
        return { under: style.borderBottomWidth, before: style.backgroundImage, shadow: style.boxShadow };
      }),
    );
    expect(found.length).toBeGreaterThan(6);
    for (const cell of found) {
      expect(cell.under).toBe("0px");
      expect(cell.before.replaceAll("rgba(0, 0, 0, 0)", "").replaceAll(/[\s,]/g, "")).toMatch(/^(none|linear-gradient\(\))$/);
      expect(cell.shadow).toBe("none");
    }
  });
}, 30_000);

/** Where the column heads end, and in the phone form where the list that scrolls begins. */
const headEdge = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>(".k2-table > thead > tr > th");
    if (head?.getClientRects().length) return head.getBoundingClientRect().bottom;
    let box = document.querySelector<HTMLElement>(".k2-table-phone")!;
    while (box.scrollHeight <= box.clientHeight || getComputedStyle(box).overflowY === "visible") box = box.parentElement!;
    return box.getBoundingClientRect().top;
  });
/** Scrolls whatever holds the table. */
const scroll = async (page: Page, by: number) => {
  await page.evaluate((by) => {
    const inside = document.querySelector<HTMLElement>(".k2-table-phone")?.getClientRects().length
      ? ".k2-table-phone [data-group]"
      : "tr[data-group]";
    let box = document.querySelector(inside)!.parentElement!;
    while (box.scrollHeight <= box.clientHeight || getComputedStyle(box).overflowY === "visible") box = box.parentElement!;
    box.scrollTop += by;
  }, by);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

for (const look of ["runs", "long"] as const)
  for (const width of [1440, 390])
    test(`${width} px, ${look}: the head of the current group stands under the column heads, and no row shines through`, async () => {
      await withLook(look, { width }, async (page) => {
        const edge = await headEdge(page);
        const x = width === 1440 ? 700 : 300;
        const { group: band, under } = themes.light;
        let heads = 0;
        // past three heads in steps that also stop while one head pushes the other away
        for (let step = 0; step < 90; step++) {
          await scroll(page, 17);
          // every line of the 36 px under the column heads belongs to the head of a group
          const bare = await page.evaluate(
            ({ x, edge }) =>
              Array.from({ length: 35 }, (_, at) => at).filter(
                (at) => !document.elementFromPoint(x, edge + at + 0.5)?.closest("[data-group]"),
              ),
            { x, edge },
          );
          expect({ step, bare }).toEqual({ step, bare: [] });
          const places = await page.evaluate(
            (edge) =>
              [...document.querySelectorAll<HTMLElement>("tr[data-group] > td, .k2-table-phone [data-group]")]
                .map((head) => head.getBoundingClientRect())
                .filter((box) => box.height > 0 && box.top > edge - 36 && box.top < edge + 36)
                .map((box) => box.top - edge),
            edge,
          );
          // at rest one head stands on the edge: its ground, then its one line, and above it the one of the column heads
          if (places.length === 1 && Math.abs(places[0]!) < 0.5) {
            heads++;
            const drawn = await paint(page, [
              ...(width === 1440 ? [[x, edge - 1] as const] : []),
              [x, edge],
              [x, edge + 34],
              [x, edge + 35],
            ]);
            const wanted = [...(width === 1440 ? [under] : []), band, band, under];
            for (const [at, found] of drawn.entries()) expectNear(`step ${step}, line ${at}`, found, wanted[at]!);
          }
        }
        expect(heads).toBeGreaterThan(5);
      });
    }, 60_000);

for (const theme of ["light", "dark"] as const)
  test(`${theme}: a closed group keeps the line under its head, also as the last row`, async () => {
    await withLook("select", { theme }, async (page) => {
      for (const toggle of await page.locator("tbody .k2-group-toggle").all()) await toggle.click();
      await settled(page);
      const found = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("tr[data-group] > td")].map((cell) => {
          const style = getComputedStyle(cell);
          return `${style.borderBottomWidth} ${style.borderBottomColor}`;
        }),
      );
      expect(found).toEqual(Array(2).fill(`1px rgb(${themes[theme].under.join(", ")})`));
    });
  }, 30_000);

/** Where the last words of each of these end. */
const ends = (page: Page, selector: string) =>
  page.evaluate(
    (selector) =>
      [...document.querySelectorAll<HTMLElement>(selector)]
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let last: Node | undefined;
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.textContent?.trim() && !node.parentElement?.closest(".k2-icon, .k2-hidden-text")) last = node;
          }
          const range = document.createRange();
          range.selectNodeContents(last!);
          return range.getBoundingClientRect().right;
        }),
    selector,
  );

for (const width of [1440, 390])
  test(`${width} px: amounts in cells have no badge, and their figures end where the column's numbers and sums do`, async () => {
    await withLook("amounts", { width }, async (page) => {
      const columns =
        width === 1440
          ? ["tbody tr:not([data-group]) > td:nth-child(2)", "tbody tr:not([data-group]) > td:nth-child(4)"]
          : [".k2-table-phone .k2-row-time"];
      const found = await Promise.all(columns.map((column) => ends(page, column)));
      for (const column of found) {
        expect(column.length).toBe(6);
        expect(Math.max(...column) - Math.min(...column), JSON.stringify(column)).toBeLessThan(0.5);
      }
      const sums = await ends(page, ".k2-group-row-meta");
      expect(sums.length).toBe(2);
      for (const sum of sums) expect(Math.abs(sum - found.at(-1)![0]!)).toBeLessThan(0.5);
      const chips = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-chip[data-kind=amount]")]
          .filter((chip) => chip.getClientRects().length > 0)
          .map((chip) => {
            const style = getComputedStyle(chip);
            const icon = chip.querySelector<HTMLElement>(".k2-icon")!;
            const arrow = icon.getBoundingClientRect();
            const words = chip.querySelector(".k2-chip-text")!.getBoundingClientRect();
            return {
              ground: style.backgroundColor,
              border: style.borderTopWidth,
              arrow: `${arrow.width}x${arrow.height} ${getComputedStyle(icon).borderTopWidth} ${getComputedStyle(icon).borderRadius}`,
              gap: Math.round(words.left - arrow.right),
            };
          }),
      );
      expect(chips.length).toBe(width === 1440 ? 8 : 4);
      for (const chip of chips) expect(chip).toEqual({ ground: "rgba(0, 0, 0, 0)", border: "0px", arrow: "14x14 0px 0px", gap: 6 });
    });
  }, 30_000);

/** The amounts that show in `inside`: how each is drawn. */
const drawn = (page: Page, inside: string) =>
  page.evaluate(
    (inside) =>
      [...document.querySelectorAll<HTMLElement>(`${inside} .k2-chip[data-kind=amount]`)]
        .filter((chip) => chip.getClientRects().length > 0)
        .map((chip) => {
          const style = getComputedStyle(chip);
          const arrow = chip.querySelector<HTMLElement>(".k2-icon")!;
          return `${style.borderTopWidth} ${style.columnGap} ${arrow.getBoundingClientRect().width}px ${getComputedStyle(arrow).borderRadius}`;
        }),
    inside,
  );
const bare = "0px 6px 14px 0px";

for (const width of [1440, 390])
  test(`${width} px: a table in a dialog or in a row's details draws its amounts like every table`, async () => {
    for (const [look, label] of [
      ["amounts-dialog", "In a dialog"],
      ["amounts-nested", "In the details"],
    ] as const)
      await withLook(look, { width }, async (page) => {
        const table = width === 1440 ? `table[aria-label="${label}"]` : `.k2-table-phone [aria-label="${label}"]`;
        const found = await drawn(page, table);
        expect(found).toEqual(Array(width === 1440 ? 4 : 2).fill(bare));
        if (width !== 1440) return;
        await settled(page);
        const heights = await page.evaluate(
          (table) =>
            [...document.querySelectorAll(`${table} tbody tr`)]
              .filter((row) => row.getClientRects().length > 0)
              .map((row) => row.getBoundingClientRect().height),
          table,
        );
        expect(heights).toEqual([40, 40, 40]);
      });
  }, 30_000);

test("an amount in a popup from a cell or in a list inside a cell or a row's details keeps its badge", async () => {
  await withLook("amounts-nested", {}, async (page) => {
    for (const inside of ["#from-cell", '[aria-label="In a cell"]', '[aria-label="In the details, as a list"]']) {
      // the popup is closed, so its chip has no box: the styles are what it would open with
      const found = await page.evaluate(
        (inside) => getComputedStyle(document.querySelector(`${inside} .k2-chip[data-kind=amount]`)!).borderTopWidth,
        inside,
      );
      expect({ inside, found }).toEqual({ inside, found: "1px" });
    }
    // a dialog that opens from a cell keeps the badge too, and a table inside it draws its cells again
    const found = await page.evaluate(() => {
      const chip = document.querySelector("#from-cell .k2-chip[data-kind=amount]")!;
      const cell = document.querySelector("td")!;
      const dialog = document.createElement("dialog");
      dialog.className = "k2-dialog";
      dialog.innerHTML = `${chip.outerHTML}<table class="k2-table"><tbody><tr><td>${chip.outerHTML}</td></tr></tbody></table>`;
      cell.append(dialog);
      return [...dialog.querySelectorAll(".k2-chip")].map((each) => getComputedStyle(each).borderTopWidth);
    });
    expect(found).toEqual(["1px", "0px"]);
  });
}, 30_000);

test("dark: a popup inside a column head keeps the quiet ink of its own ground", async () => {
  await withLook("amounts", { theme: "dark" }, async (page) => {
    const inks = await page.evaluate(() => {
      const popup = document.createElement("div");
      popup.popover = "auto";
      document.querySelector("thead th")!.append(popup);
      const ink = (element: Element) => getComputedStyle(element).getPropertyValue("--k2-subtle");
      return { popup: ink(popup), page: ink(document.body), head: ink(document.querySelector("thead th")!) };
    });
    expect(inks.popup).toBe(inks.page);
    expect(inks.head).not.toBe(inks.page);
  });
}, 30_000);

/** The contrast of every word and every sign that shows in the column heads and the heads of groups. */
const contrasts = (page: Page) =>
  page.evaluate(() => {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const light = (colour: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
        const part = value / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ground = (element: Element): string => {
      const colour = getComputedStyle(element).backgroundColor;
      return colour === "rgba(0, 0, 0, 0)" && element.parentElement ? ground(element.parentElement) : colour;
    };
    return [...document.querySelectorAll<HTMLElement>("thead th *, tr[data-group] *, .k2-table-phone [data-group] *")]
      .filter(
        (element) =>
          element.getClientRects().length > 0 &&
          !element.closest(".k2-hidden-text") &&
          (element.matches(".k2-icon") || [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim())),
      )
      .map((element) => {
        const [ink, under] = [light(getComputedStyle(element).color), light(ground(element))].sort((a, b) => b - a);
        return { what: element.textContent?.trim() || element.closest("[class]")?.className, ratio: (ink! + 0.05) / (under! + 0.05) };
      });
  });

for (const theme of ["light", "dark"] as const)
  test(`${theme}: every word and sign in the column heads and group heads keeps 4.5 to 1, also on a pressed filter`, async () => {
    for (const width of [1440, 390])
      await withLook("amounts", { theme, width }, async (page) => {
        const check = async () => {
          const found = await contrasts(page);
          expect(found.length).toBeGreaterThan(width === 1440 ? 12 : 6);
          expect(found.filter((each) => each.ratio < 4.5)).toEqual([]);
        };
        await check();
        if (width === 1440) {
          const filter = page.locator("thead .k2-th-filter");
          await hoverInPlace(filter);
          await settled(page);
          // the pressed filter takes the step after the head's ground, so its fill shows
          expect(
            await filter.evaluate(
              (button) => getComputedStyle(button).backgroundColor !== getComputedStyle(button.closest("th")!).backgroundColor,
            ),
          ).toBe(true);
          await check();
        }
      });
  }, 60_000);

test("the '…' of a row has 3:1 on every ground: at rest, under the pointer, chosen, open and in a group", async () => {
  for (const theme of ["light", "dark"] as const) {
    // `controls` has a chosen and an open row, `groups` the rows under a group head; late rows carry a warning dot
    for (const [look, names] of [
      ["controls", ["Oak shelf", "Walnut table", "Maple chair"]],
      ["groups", ["Oak shelf", "Maple chair"]],
    ] as const) {
      await withLook(look, { theme }, async (page) => {
        for (const name of names) {
          const row = rowOf(page, name);
          const more = row.locator("[data-row-menu] button");
          await more.evaluate((button) => button.setAttribute("data-sample", ""));
          const contrast = async () =>
            (await paintedContrast(page, [{ name: "dots", selector: "[data-sample] .k2-icon", ground: "[data-sample]" }])).dots!;
          const color = () => more.evaluate((button) => getComputedStyle(button).color);
          await page.mouse.move(1439, 519);
          await settled(page);
          const quiet = await color();
          expect({ theme, look, name, rest: (await contrast()) >= 3 }).toEqual({ theme, look, name, rest: true });
          await hoverInPlace(row);
          await settled(page);
          expect({ theme, look, name, row: (await contrast()) >= 3 }).toEqual({ theme, look, name, row: true });
          await hoverInPlace(more);
          await settled(page);
          // under the pointer it takes the text colour
          expect(await color()).not.toBe(quiet);
          expect({ theme, look, name, dots: (await contrast()) >= 3 }).toEqual({ theme, look, name, dots: true });
          await more.click();
          await page.getByRole("menuitem", { name: "Copy" }).waitFor();
          await page.mouse.move(1439, 519);
          await settled(page);
          expect(await color()).not.toBe(quiet);
          expect({ theme, look, name, open: (await contrast()) >= 3 }).toEqual({ theme, look, name, open: true });
          await page.keyboard.press("Escape");
          await page.getByRole("menuitem", { name: "Copy" }).waitFor({ state: "hidden" });
          await more.evaluate((button) => button.removeAttribute("data-sample"));
        }
      });
    }
  }
}, 60_000);
